// Fase 0: modo demo, cuentas demo, administrador de reemplazo y revocación de
// sesiones. Requiere una base de datos local o aislada y vacía de
// administradores reales ajenos a estas pruebas solo donde se indica.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../db";
import { hashPassword, verifyPassword } from "../password";
import { isBlockedDemoAccount, isDemoModeEnabled } from "../demoMode";
import { generateRandomPassword, isLocalDatabaseUrl } from "../secrets";
import { ensureDemoUser } from "../demoAccounts";
import { AdminError, setUserActive } from "./admin";
import {
  createReplacementAdmin,
  DemoSecurityError,
  inspectDemoAccounts,
  secureDemoAccounts,
} from "./demoSecurity";

if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
  throw new Error("Estas pruebas modifican administradores: solo base local.");
}

const RUN = Date.now().toString(36);
const created: string[] = [];
const ADMIN_PASSWORD = generateRandomPassword();

async function makeUser(
  role: "ADMIN" | "AGENT" | "BUYER",
  opts: { demo?: boolean; active?: boolean; sessions?: number } = {},
) {
  const domain = opts.demo ? "@propiedadconecta.test" : "@test.local";
  const user = await prisma.user.create({
    data: {
      email: `sec-${RUN}-${created.length}${domain}`,
      passwordHash: await hashPassword(ADMIN_PASSWORD),
      name: "Usuario de prueba",
      role,
      active: opts.active ?? true,
    },
  });
  created.push(user.id);
  for (let i = 0; i < (opts.sessions ?? 0); i++) {
    await prisma.session.create({
      data: { id: randomUUID(), userId: user.id, expiresAt: new Date(Date.now() + 3600_000) },
    });
  }
  return user;
}

const sessionsOf = (userId: string) => prisma.session.count({ where: { userId } });
const reload = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

// El procedimiento actúa sobre TODAS las cuentas demo y mira todos los
// administradores. Para no alterar datos ajenos (por ejemplo los del seed),
// esas pruebas solo corren si la base no tiene cuentas demo previas.
const demoWhere = { email: { endsWith: "@propiedadconecta.test" } };
let foreignDemo: boolean | undefined;

async function cleanup() {
  const demo = await prisma.user.findMany({ where: demoWhere, select: { id: true } });
  const replacements = await prisma.user.findMany({
    where: { email: { startsWith: `reemplazo-${RUN}` } },
    select: { id: true },
  });
  const ids = [...created.splice(0), ...demo.map((d) => d.id), ...replacements.map((r) => r.id)];
  await prisma.auditLog.deleteMany({ where: { OR: [{ userId: { in: ids } }, { entityId: { in: ids } }] } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

type Ctx = { skip: (reason: string) => void };

function dbTest(name: string, fn: (t: Ctx) => Promise<void>) {
  test(name, async (t) => {
    foreignDemo ??= (await prisma.user.count({ where: demoWhere })) > 0;
    if (foreignDemo) return t.skip("la base tiene cuentas demo previas: usa una base aislada");
    await cleanup();
    await fn(t);
  });
}

after(async () => {
  if (foreignDemo === false) await cleanup();
  await prisma.$disconnect();
});

// ---------- Configuración ----------

test("el modo demo está disponible en desarrollo local", () => {
  assert.equal(isDemoModeEnabled({ NODE_ENV: "development" }), true);
  assert.equal(isDemoModeEnabled({}), true);
});

test("el modo demo está deshabilitado en producción y en Vercel, sin forma de activarlo", () => {
  for (const env of [
    { NODE_ENV: "production" },
    { NODE_ENV: "production", DEMO_MODE: "on" },
    { VERCEL_ENV: "production" },
    { VERCEL_ENV: "preview", DEMO_MODE: "on" },
    { NODE_ENV: "development", DEMO_MODE: "off" },
  ]) {
    assert.equal(isDemoModeEnabled(env), false, JSON.stringify(env));
  }
});

test("en producción se bloquean cuentas demo no administradoras, no usuarios reales", () => {
  const prod = { NODE_ENV: "production" };
  const demo = (role: string) => ({ email: "Demo-X@PropiedadConecta.test", role });
  assert.equal(isBlockedDemoAccount(demo("AGENT"), prod), true);
  assert.equal(isBlockedDemoAccount(demo("BUYER"), prod), true);
  // Administrador demo: no se bloquea por código para no perder el acceso.
  assert.equal(isBlockedDemoAccount(demo("ADMIN"), prod), false);
  assert.equal(isBlockedDemoAccount({ email: "a@real.com", role: "AGENT" }, prod), false);
  assert.equal(isBlockedDemoAccount(demo("AGENT"), { NODE_ENV: "development" }), false);
});

test("solo una base local se considera local", () => {
  assert.equal(isLocalDatabaseUrl("postgres://u:p@localhost:5432/db"), true);
  assert.equal(isLocalDatabaseUrl("postgres://u:p@127.0.0.1:5432/db"), true);
  assert.equal(isLocalDatabaseUrl("postgres://u:p@ep-algo.neon.tech/db"), false);
  assert.equal(isLocalDatabaseUrl("postgres://u:p@localhost/db?host=ep-algo.neon.tech"), false);
  assert.equal(isLocalDatabaseUrl(undefined), false);
});

test("las contraseñas generadas son largas y distintas", () => {
  const a = generateRandomPassword();
  assert.ok(a.length >= 32 && a.length <= 72);
  assert.notEqual(a, generateRandomPassword());
});

dbTest("ensureDemoUser falla en producción y no crea nada", async () => {
  const original = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "production";
  try {
    await assert.rejects(ensureDemoUser("AGENT"));
  } finally {
    if (original === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = original;
  }
  assert.equal(
    await prisma.user.count({ where: { email: { endsWith: "@propiedadconecta.test" } } }),
    0,
  );
});

dbTest("ensureDemoUser crea la cuenta con una contraseña distinta en cada creación", async () => {
  const first = await ensureDemoUser("BUYER");
  await prisma.user.delete({ where: { id: first.id } });
  const second = await ensureDemoUser("BUYER");
  assert.notEqual(first.passwordHash, second.passwordHash);
  assert.equal((await ensureDemoUser("BUYER")).passwordHash, second.passwordHash);
});

// ---------- Revocación de sesiones y protección administrativa ----------

dbTest("desactivar una cuenta borra sus sesiones y reactivarla no las revive", async () => {
  const admin = await makeUser("ADMIN");
  const agent = await makeUser("AGENT", { sessions: 2 });
  await setUserActive(admin.id, agent.id, false);
  assert.equal(await sessionsOf(agent.id), 0);
  await setUserActive(admin.id, agent.id, true);
  assert.equal(await sessionsOf(agent.id), 0);
});

dbTest("un administrador no puede desactivarse a sí mismo", async () => {
  const admin = await makeUser("ADMIN", { sessions: 1 });
  await assert.rejects(setUserActive(admin.id, admin.id, false), AdminError);
  assert.equal((await reload(admin.id)).active, true);
  assert.equal(await sessionsOf(admin.id), 1);
});

dbTest("un administrador demo no puede desactivar a otro administrador", async () => {
  const real = await makeUser("ADMIN");
  const demo = await makeUser("ADMIN", { demo: true });
  await assert.rejects(setUserActive(demo.id, real.id, false), AdminError);
  assert.equal((await reload(real.id)).active, true);
});

dbTest("un administrador real puede desactivar al administrador demo", async () => {
  const real = await makeUser("ADMIN");
  const demo = await makeUser("ADMIN", { demo: true, sessions: 1 });
  await setUserActive(real.id, demo.id, false);
  assert.equal((await reload(demo.id)).active, false);
  assert.equal(await sessionsOf(demo.id), 0);
});

dbTest("dos administradores desactivándose a la vez no dejan el sistema sin ninguno", async () => {
  const a = await makeUser("ADMIN");
  const b = await makeUser("ADMIN");
  const results = await Promise.allSettled([
    setUserActive(a.id, b.id, false),
    setUserActive(b.id, a.id, false),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const active = await prisma.user.count({ where: { id: { in: [a.id, b.id] }, active: true } });
  assert.equal(active, 1);
});

// ---------- Procedimiento sobre cuentas demo ----------

dbTest("secure: desactiva, cambia la contraseña y borra sesiones de todas las cuentas demo", async () => {
  const real = await makeUser("ADMIN");
  const demoAdmin = await makeUser("ADMIN", { demo: true, sessions: 2 });
  const demoAgent = await makeUser("AGENT", { demo: true, sessions: 1 });

  const { secured } = await secureDemoAccounts(prisma, {
    verifiedAdminEmail: real.email,
    verifiedAdminPassword: ADMIN_PASSWORD,
  });
  assert.equal(secured.length, 2);
  for (const before of [demoAdmin, demoAgent]) {
    const now = await reload(before.id);
    assert.equal(now.active, false);
    assert.equal(await verifyPassword(ADMIN_PASSWORD, now.passwordHash), false);
    assert.equal(await sessionsOf(before.id), 0);
  }
  assert.equal((await reload(real.id)).active, true);
});

dbTest("secure: repetirlo no vuelve a modificar cuentas ya aseguradas", async () => {
  const real = await makeUser("ADMIN");
  const demo = await makeUser("BUYER", { demo: true });
  const params = { verifiedAdminEmail: real.email, verifiedAdminPassword: ADMIN_PASSWORD };
  await secureDemoAccounts(prisma, params);
  const hash = (await reload(demo.id)).passwordHash;
  const second = await secureDemoAccounts(prisma, params);
  assert.deepEqual(second.secured, []);
  assert.equal((await reload(demo.id)).passwordHash, hash);
});

dbTest("secure: se niega sin credenciales verificadas y no cambia nada", async () => {
  const real = await makeUser("ADMIN");
  const inactive = await makeUser("ADMIN", { active: false });
  const agent = await makeUser("AGENT");
  const demo = await makeUser("ADMIN", { demo: true, sessions: 1 });
  const attempts = [
    { verifiedAdminEmail: real.email, verifiedAdminPassword: "incorrecta" },
    { verifiedAdminEmail: inactive.email, verifiedAdminPassword: ADMIN_PASSWORD },
    { verifiedAdminEmail: agent.email, verifiedAdminPassword: ADMIN_PASSWORD },
    { verifiedAdminEmail: demo.email, verifiedAdminPassword: ADMIN_PASSWORD },
    { verifiedAdminEmail: "nadie@test.local", verifiedAdminPassword: ADMIN_PASSWORD },
  ];
  for (const attempt of attempts) {
    await assert.rejects(secureDemoAccounts(prisma, attempt), DemoSecurityError);
  }
  assert.equal((await reload(demo.id)).active, true);
  assert.equal((await reload(demo.id)).passwordHash, demo.passwordHash);
  assert.equal(await sessionsOf(demo.id), 1);
});

dbTest("secure: un fallo a mitad de la transacción revierte todas las cuentas", async () => {
  const real = await makeUser("ADMIN");
  const first = await makeUser("AGENT", { demo: true, sessions: 1 });
  const second = await makeUser("BUYER", { demo: true, sessions: 1 });
  let updates = 0;
  const failing = prisma.$extends({
    query: {
      user: {
        async update({ args, query }) {
          if (++updates === 2) throw new Error("fallo simulado");
          return query(args);
        },
      },
    },
  }) as unknown as typeof prisma;

  await assert.rejects(
    secureDemoAccounts(failing, {
      verifiedAdminEmail: real.email,
      verifiedAdminPassword: ADMIN_PASSWORD,
    }),
  );
  for (const before of [first, second]) {
    assert.equal((await reload(before.id)).active, true);
    assert.equal(await sessionsOf(before.id), 1);
  }
});

// createReplacementAdmin mira TODOS los administradores de la base: estas
// pruebas exigen que no haya otros, cosa cierta en una base aislada.
async function skipIfForeignAdmins(t: { skip: (reason: string) => void }) {
  const foreign = await prisma.user.count({
    where: { role: "ADMIN", id: { notIn: created } },
  });
  if (foreign > 0) t.skip("la base tiene administradores ajenos a la prueba");
  return foreign > 0;
}

dbTest("create-admin: solo funciona cuando todos los administradores son demo", async (t) => {
  if (await skipIfForeignAdmins(t)) return;
  const demo = await makeUser("ADMIN", { demo: true });
  const email = `reemplazo-${RUN}@test.local`;
  const { password } = await createReplacementAdmin(prisma, { name: "Real", email });
  const admin = await prisma.user.findUniqueOrThrow({ where: { email } });
  assert.equal(admin.role, "ADMIN");
  assert.equal(await verifyPassword(password, admin.passwordHash), true);
  assert.equal((await reload(demo.id)).active, true, "no toca cuentas existentes");

  await assert.rejects(
    createReplacementAdmin(prisma, { name: "Otro", email: `reemplazo-${RUN}-b@test.local` }),
    DemoSecurityError,
  );
  const state = await inspectDemoAccounts(prisma);
  assert.equal(state.activeRealAdmins.length, 1);
});

dbTest("create-admin: se niega sin administradores, con correo demo o ya usado", async (t) => {
  if (await skipIfForeignAdmins(t)) return;
  const email = `reemplazo-${RUN}-c@test.local`;
  await assert.rejects(createReplacementAdmin(prisma, { name: "Real", email }), DemoSecurityError);

  await makeUser("ADMIN", { demo: true });
  const agent = await makeUser("AGENT");
  for (const bad of ["x@propiedadconecta.test", agent.email, "no-es-correo"]) {
    await assert.rejects(
      createReplacementAdmin(prisma, { name: "Real", email: bad }),
      DemoSecurityError,
    );
  }
  assert.equal((await reload(agent.id)).role, "AGENT");
});

dbTest("create-admin: dos ejecuciones simultáneas crean un solo administrador", async (t) => {
  if (await skipIfForeignAdmins(t)) return;
  await makeUser("ADMIN", { demo: true });
  const results = await Promise.allSettled(
    ["d", "e"].map((s) =>
      createReplacementAdmin(prisma, { name: "Real", email: `reemplazo-${RUN}-${s}@test.local` }),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});
