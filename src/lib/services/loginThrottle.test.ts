// Límite de intentos de ingreso. Corre contra la base local aislada, sin mocks:
// cada prueba crea sus propios correos e IP al azar y todo se limpia al final.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomInt } from "crypto";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { authenticate, AuthError } from "./authService";
import {
  consumeLoginAttempt,
  loginBlockedMessage,
  loginThrottleKey,
  pruneLoginThrottle,
  recordLoginSuccess,
  LOGIN_EMAIL_MAX_FAILURES,
  LOGIN_IP_MAX_FAILURES,
  LOGIN_WINDOW_SECONDS,
} from "./loginThrottle";

const RUN_ID = Date.now().toString(36);
const usedEmails = new Set<string>();
const usedIps = new Set<string>();
const createdUserIds: string[] = [];
let counter = 0;

function newEmail() {
  const email = `limite-${RUN_ID}-${counter++}@test.local`;
  usedEmails.add(email);
  return email;
}

function newIp() {
  const ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`;
  usedIps.add(ip);
  return ip;
}

const PASSWORD = "contraseña-correcta-1";

async function newUser() {
  const email = newEmail();
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword(PASSWORD),
      name: "Prueba de límite",
      role: "BUYER",
    },
  });
  createdUserIds.push(user.id);
  return user;
}

async function failedLogin(email: string, ip: string | null) {
  await assert.rejects(authenticate(email, "incorrecta", ip), AuthError);
}

async function rowFor(scope: "email" | "ip", value: string) {
  return prisma.loginThrottle.findUnique({ where: { key: loginThrottleKey(scope, value) } });
}

async function expireWindow(scope: "email" | "ip", value: string) {
  await prisma.loginThrottle.update({
    where: { key: loginThrottleKey(scope, value) },
    data: { windowStart: new Date(Date.now() - (LOGIN_WINDOW_SECONDS + 5) * 1000) },
  });
}

after(async () => {
  const keys = [
    ...[...usedEmails].map((e) => loginThrottleKey("email", e)),
    ...[...usedIps].map((ip) => loginThrottleKey("ip", ip)),
  ];
  await prisma.loginThrottle.deleteMany({ where: { key: { in: keys } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

test("los cinco primeros intentos fallidos de una cuenta pasan y el sexto se bloquea", async () => {
  const email = newEmail();
  for (let i = 0; i < LOGIN_EMAIL_MAX_FAILURES; i++) {
    assert.deepEqual(await consumeLoginAttempt({ email }), { allowed: true });
  }
  const blocked = await consumeLoginAttempt({ email });
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.ok(blocked.retryAfterSeconds >= 1 && blocked.retryAfterSeconds <= LOGIN_WINDOW_SECONDS);
  }
});

test("una ráfaga en paralelo no deja comprobar más contraseñas que el máximo", async () => {
  const email = newEmail();
  const ip = newIp();
  const limits = { windowSeconds: LOGIN_WINDOW_SECONDS, emailMax: 5, ipMax: 1000 };
  const results = await Promise.all(Array.from({ length: 40 }, () => consumeLoginAttempt({ email, ip }, limits)));
  assert.equal(results.filter((r) => r.allowed).length, 5);
  assert.equal((await rowFor("email", email))!.failures, 40);
});

test("con la cuenta bloqueada, ni la contraseña correcta entra", async () => {
  const user = await newUser();
  const ip = newIp();
  for (let i = 0; i < LOGIN_EMAIL_MAX_FAILURES; i++) await failedLogin(user.email, ip);

  await assert.rejects(authenticate(user.email, PASSWORD, ip), (e: unknown) => {
    assert.ok(e instanceof AuthError);
    assert.match((e as Error).message, /Demasiados intentos fallidos/);
    return true;
  });
});

test("un correo que no existe se comporta igual, así el bloqueo no revela qué cuentas hay", async () => {
  const email = newEmail(); // sin usuario
  const ip = newIp();
  const messages: string[] = [];
  for (let i = 0; i < LOGIN_EMAIL_MAX_FAILURES + 1; i++) {
    try {
      await authenticate(email, "cualquiera", ip);
    } catch (e) {
      messages.push((e as Error).message);
    }
  }
  assert.equal(messages.length, LOGIN_EMAIL_MAX_FAILURES + 1);
  assert.deepEqual(new Set(messages.slice(0, LOGIN_EMAIL_MAX_FAILURES)), new Set(["Email o contraseña incorrectos."]));
  assert.match(messages[LOGIN_EMAIL_MAX_FAILURES], /Demasiados intentos fallidos/);
});

test("seguir intentando no alarga el bloqueo", async () => {
  const email = newEmail();
  for (let i = 0; i < LOGIN_EMAIL_MAX_FAILURES; i++) await consumeLoginAttempt({ email });
  const first = await consumeLoginAttempt({ email });
  const startBefore = (await rowFor("email", email))!.windowStart.getTime();
  for (let i = 0; i < 10; i++) await consumeLoginAttempt({ email });
  const startAfter = (await rowFor("email", email))!.windowStart.getTime();
  assert.equal(startAfter, startBefore);
  assert.equal(first.allowed, false);
});

test("al terminar la ventana se puede volver a intentar y el contador empieza de cero", async () => {
  const email = newEmail();
  for (let i = 0; i < LOGIN_EMAIL_MAX_FAILURES + 2; i++) await consumeLoginAttempt({ email });
  assert.equal((await consumeLoginAttempt({ email })).allowed, false);

  await expireWindow("email", email);
  assert.deepEqual(await consumeLoginAttempt({ email }), { allowed: true });
  assert.equal((await rowFor("email", email))!.failures, 1);
});

test("un ingreso correcto deja la cuenta sin intentos fallidos", async () => {
  const user = await newUser();
  const ip = newIp();
  for (let i = 0; i < LOGIN_EMAIL_MAX_FAILURES - 1; i++) await failedLogin(user.email, ip);
  const logged = await authenticate(user.email, PASSWORD, ip);
  assert.equal(logged.id, user.id);
  assert.equal(await rowFor("email", user.email), null);

  // Tras entrar bien, vuelve a tener todos sus intentos.
  for (let i = 0; i < LOGIN_EMAIL_MAX_FAILURES; i++) await failedLogin(user.email, ip);
});

test("el correo cuenta igual sin importar mayúsculas ni espacios", async () => {
  const email = newEmail();
  for (let i = 0; i < LOGIN_EMAIL_MAX_FAILURES; i++) await consumeLoginAttempt({ email });
  const variant = `  ${email.toUpperCase()} `;
  assert.equal((await consumeLoginAttempt({ email: variant })).allowed, false);
});

test("la IP frena probar una contraseña contra muchas cuentas", async () => {
  const ip = newIp();
  for (let i = 0; i < LOGIN_IP_MAX_FAILURES; i++) {
    await failedLogin(newEmail(), ip); // cada intento a una cuenta distinta
  }
  // Una cuenta nueva, que nunca falló, queda bloqueada por la IP.
  await assert.rejects(authenticate(newEmail(), "otra", ip), /Demasiados intentos fallidos/);
  // Otra IP no se ve afectada.
  await failedLogin(newEmail(), newIp());
});

test("los ingresos correctos devuelven su intento a la IP: una oficina entera no se bloquea", async () => {
  const ip = newIp();
  const user = await newUser();
  for (let i = 0; i < LOGIN_IP_MAX_FAILURES * 2; i++) {
    await authenticate(user.email, PASSWORD, ip);
  }
  assert.equal((await rowFor("ip", ip))!.failures, 0);
});

test("acertar una cuenta propia no reinicia el límite de la IP mientras se prueban las ajenas", async () => {
  const ip = newIp();
  const own = await newUser();
  for (let i = 0; i < LOGIN_IP_MAX_FAILURES - 1; i++) {
    await failedLogin(newEmail(), ip);
    await authenticate(own.email, PASSWORD, ip); // el éxito solo devuelve SU intento
  }
  // Los fallos siguen todos contados: los éxitos no los borraron.
  assert.equal((await rowFor("ip", ip))!.failures, LOGIN_IP_MAX_FAILURES - 1);
  await failedLogin(newEmail(), ip); // el último intento permitido
  await assert.rejects(authenticate(newEmail(), "otra", ip), /Demasiados intentos fallidos/);
});

test("sin IP fiable solo cuenta el correo y no se crea ningún contador compartido", async () => {
  const before = await prisma.loginThrottle.count({ where: { key: { startsWith: "ip:" } } });
  const email = newEmail();
  for (let i = 0; i < LOGIN_EMAIL_MAX_FAILURES; i++) await failedLogin(email, null);
  await assert.rejects(authenticate(email, "otra", null), /Demasiados intentos fallidos/);
  assert.equal(await prisma.loginThrottle.count({ where: { key: { startsWith: "ip:" } } }), before);
});

test("los contadores no guardan el correo ni la IP en claro", async () => {
  const email = newEmail();
  const ip = newIp();
  await consumeLoginAttempt({ email, ip });
  const rows = await prisma.loginThrottle.findMany({
    where: { key: { in: [loginThrottleKey("email", email), loginThrottleKey("ip", ip)] } },
  });
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.match(row.key, /^(email|ip):[0-9a-f]{64}$/);
    assert.ok(!row.key.includes(email) && !row.key.includes(ip));
  }
});

test("cruzar el máximo deja un solo aviso en la auditoría, también en una ráfaga, sin datos personales", async () => {
  const email = newEmail();
  const ip = newIp();
  const before = await prisma.auditLog.count({ where: { action: "LOGIN_THROTTLED" } });
  const limits = { windowSeconds: LOGIN_WINDOW_SECONDS, emailMax: 3, ipMax: 1000 };
  await Promise.all(Array.from({ length: 25 }, () => consumeLoginAttempt({ email, ip }, limits)));
  const entries = await prisma.auditLog.findMany({
    where: { action: "LOGIN_THROTTLED" },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  assert.equal((await prisma.auditLog.count({ where: { action: "LOGIN_THROTTLED" } })) - before, 1);
  const mine = entries[0];
  assert.deepEqual(mine.metadata, { scope: "email" });
  assert.equal(mine.userId, null);
  assert.ok(!JSON.stringify(mine).includes(email) && !JSON.stringify(mine).includes(ip));
});

test("la limpieza borra solo los contadores vencidos hace mucho", async () => {
  const old = newEmail();
  const recent = newEmail();
  await consumeLoginAttempt({ email: old });
  await consumeLoginAttempt({ email: recent });
  await prisma.loginThrottle.update({
    where: { key: loginThrottleKey("email", old) },
    data: { windowStart: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) },
  });
  await pruneLoginThrottle();
  assert.equal(await rowFor("email", old), null);
  assert.ok(await rowFor("email", recent));
});

test("recordLoginSuccess sin contadores previos no falla", async () => {
  await recordLoginSuccess({ email: newEmail(), ip: newIp() });
});

test("el mensaje de bloqueo indica los minutos que faltan", () => {
  assert.match(loginBlockedMessage(1), /en 1 minuto\./);
  assert.match(loginBlockedMessage(61), /en 2 minutos\./);
  assert.match(loginBlockedMessage(15 * 60), /en 15 minutos\./);
  assert.match(loginBlockedMessage(0), /en 1 minuto\./);
});
