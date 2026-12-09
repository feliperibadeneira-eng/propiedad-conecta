// Límite de intentos de ingreso.
//
// Dos contadores independientes, ambos en la tabla LoginThrottle (la aplicación
// corre en funciones sin memoria compartida):
//  - por correo: frena adivinar la contraseña de una cuenta;
//  - por IP: frena probar una contraseña contra muchas cuentas.
// Cada uno es una ventana fija que empieza en el primer intento. Al pasar el
// máximo, el siguiente intento se rechaza SIN comprobar la contraseña (aunque
// fuera la correcta) hasta que la ventana termine. Seguir intentando no alarga
// el bloqueo.
//
// El intento se cuenta ANTES de comprobar la contraseña, en una sola sentencia
// SQL atómica: una ráfaga en paralelo no puede comprobar más contraseñas que el
// máximo. Si el ingreso sale bien se devuelve lo contado.
//
// La clave del correo se calcula con el texto escrito, exista o no la cuenta,
// así el bloqueo no revela qué correos están registrados. Ningún contador guarda
// el correo ni la IP en claro.
//
// Límite conocido: quien conoce un correo puede bloquearlo hasta 15 minutos
// gastando intentos. Es el precio de frenar la adivinanza.
import { createHash } from "crypto";
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/services/audit";

export const LOGIN_WINDOW_SECONDS = 15 * 60;
export const LOGIN_EMAIL_MAX_FAILURES = 5;
export const LOGIN_IP_MAX_FAILURES = 20;
// Las filas con la ventana vencida hace más de esto se borran.
const PRUNE_AFTER_SECONDS = 24 * 60 * 60;
const PRUNE_PROBABILITY = 0.02;

export type LoginLimits = { windowSeconds: number; emailMax: number; ipMax: number };

const DEFAULT_LIMITS: LoginLimits = {
  windowSeconds: LOGIN_WINDOW_SECONDS,
  emailMax: LOGIN_EMAIL_MAX_FAILURES,
  ipMax: LOGIN_IP_MAX_FAILURES,
};

type Scope = "email" | "ip";

export function loginThrottleKey(scope: Scope, value: string): string {
  const normalized = scope === "email" ? value.trim().toLowerCase() : value.trim();
  return `${scope}:${createHash("sha256").update(normalized).digest("hex")}`;
}

export type LoginAttemptDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

type Hit = { failures: number; retryAfter: number };

// Suma un intento al contador (o abre una ventana nueva si la anterior venció)
// y devuelve el total y cuánto falta para que la ventana termine. Todo con el
// reloj de la base de datos.
async function hit(key: string, windowSeconds: number): Promise<Hit> {
  const rows = await prisma.$queryRaw<Hit[]>`
    INSERT INTO "LoginThrottle" ("key", "failures", "windowStart")
    VALUES (${key}, 1, now() AT TIME ZONE 'UTC')
    ON CONFLICT ("key") DO UPDATE SET
      "failures" = CASE
        WHEN "LoginThrottle"."windowStart" <= (now() AT TIME ZONE 'UTC') - make_interval(secs => ${windowSeconds}::float8)
        THEN 1 ELSE "LoginThrottle"."failures" + 1 END,
      "windowStart" = CASE
        WHEN "LoginThrottle"."windowStart" <= (now() AT TIME ZONE 'UTC') - make_interval(secs => ${windowSeconds}::float8)
        THEN now() AT TIME ZONE 'UTC' ELSE "LoginThrottle"."windowStart" END
    RETURNING
      "failures",
      GREATEST(CEIL(EXTRACT(EPOCH FROM (
        "windowStart" + make_interval(secs => ${windowSeconds}::float8) - (now() AT TIME ZONE 'UTC')
      ))), 1)::int AS "retryAfter"`;
  return rows[0];
}

export async function pruneLoginThrottle(olderThanSeconds = PRUNE_AFTER_SECONDS): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "LoginThrottle"
    WHERE "windowStart" < (now() AT TIME ZONE 'UTC') - make_interval(secs => ${olderThanSeconds}::float8)`;
}

// Cuenta un intento de ingreso y decide si puede seguir. `ip` es null cuando no
// hay una dirección fiable: entonces solo cuenta el correo.
export async function consumeLoginAttempt(
  params: { email: string; ip?: string | null },
  limits: LoginLimits = DEFAULT_LIMITS,
): Promise<LoginAttemptDecision> {
  const byEmail = await hit(loginThrottleKey("email", params.email), limits.windowSeconds);
  const byIp = params.ip ? await hit(loginThrottleKey("ip", params.ip), limits.windowSeconds) : null;

  // Un solo intento obtiene exactamente max + 1: ese deja el aviso en la
  // auditoría, sin repetirlo en cada intento rechazado ni guardar datos
  // personales.
  const crossed: Scope[] = [];
  if (byEmail.failures === limits.emailMax + 1) crossed.push("email");
  if (byIp && byIp.failures === limits.ipMax + 1) crossed.push("ip");
  for (const scope of crossed) {
    await logAudit({ action: "LOGIN_THROTTLED", entityType: "LoginThrottle", metadata: { scope } });
  }

  if (Math.random() < PRUNE_PROBABILITY) {
    await pruneLoginThrottle().catch(() => undefined);
  }

  const waits: number[] = [];
  if (byEmail.failures > limits.emailMax) waits.push(byEmail.retryAfter);
  if (byIp && byIp.failures > limits.ipMax) waits.push(byIp.retryAfter);
  return waits.length ? { allowed: false, retryAfterSeconds: Math.max(...waits) } : { allowed: true };
}

// Ingreso correcto: la cuenta queda sin intentos fallidos y la IP recupera el
// intento que se le contó. No se borra el contador de la IP: quien acierta una
// cuenta propia no puede así reiniciar el límite mientras prueba las ajenas.
export async function recordLoginSuccess(params: { email: string; ip?: string | null }): Promise<void> {
  await prisma.$executeRaw`DELETE FROM "LoginThrottle" WHERE "key" = ${loginThrottleKey("email", params.email)}`;
  if (params.ip) {
    await prisma.$executeRaw`
      UPDATE "LoginThrottle" SET "failures" = GREATEST("failures" - 1, 0)
      WHERE "key" = ${loginThrottleKey("ip", params.ip)}`;
  }
}

export function loginBlockedMessage(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Demasiados intentos fallidos. Inténtalo de nuevo en ${minutes} ${minutes === 1 ? "minuto" : "minutos"}.`;
}
