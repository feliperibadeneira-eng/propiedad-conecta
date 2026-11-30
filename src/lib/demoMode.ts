// Reglas del modo demo, sin dependencias de servidor ni de base de datos.
import { isLocalEnvironment } from "./environment";

// El dominio actual y el que usó el proyecto antes de cambiar de nombre: pueden
// quedar cuentas de cualquiera de los dos.
export const DEMO_EMAIL_DOMAINS = ["propiedadconecta.test", "propertymatch.test"] as const;

type Env = Record<string, string | undefined>;

// Apagado salvo que se pida con DEMO_MODE="on", y aun así solo en un entorno
// local demostrado. Ningún valor lo habilita en producción ni en Vercel.
export function isDemoModeEnabled(env: Env = process.env): boolean {
  return env.DEMO_MODE === "on" && isLocalEnvironment(env);
}

// Incluye subdominios y el punto final, que identifican el mismo dominio.
export function isDemoEmail(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at < 0) return false;
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/\.+$/, "");
  return DEMO_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

// Una cuenta demo administradora NO se bloquea desde el código: si fuera el
// único administrador funcional, desplegar esto dejaría el sistema sin
// acceso. Se desactiva solo con prisma/secure-demo-accounts.ts, que exige
// otro administrador real con credenciales verificadas.
export function isBlockedDemoAccount(
  user: { email: string; role: string },
  env: Env = process.env,
): boolean {
  return !isDemoModeEnabled(env) && user.role !== "ADMIN" && isDemoEmail(user.email);
}
