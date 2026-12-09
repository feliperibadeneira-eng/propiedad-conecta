// Fase 0: modo demo, cuentas demo, administrador de reemplazo y revocación de
// sesiones. Requiere una base de datos local o aislada y vacía de
// administradores reales ajenos a estas pruebas solo donde se indica.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../db";
import { hashPassword, verifyPassword } from "../password";
import { generateRandomPassword } from "../secrets";
import { ensureDemoUser } from "../demoAccounts";
import { DEMO_EMAIL_DOMAINS } from "../demoMode";
import { gate, singleSessionDatabase } from "../testHelpers";
import { AdminError, setUserActive } from "./admin";
import {
  createReplacementAdmin,
  DemoSecurityError,
  inspectDemoAccounts,
  secureDemoAccounts,
} from "./demoSecurity";

const RUN = Date.now().toString(36);
const created: string[] = [];
const ADMIN_PASSWORD = generateRandomPassword();

async function makeUser(
  role: "ADMIN" | "AGENT" | "BUYER",
  opts: { demo?: boolean; legacy?: boolean; active?: boolean; sessions?: number } = {},
) {
  const domain = opts.legacy
    ? "@propertymatch.test"
    : opts.demo
      ? "@propiedadconecta.test"
      : "@test.local";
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
const demoWhere = { OR: DEMO_EMAIL_DOMAINS.map((d) => ({ email: { endsWith: `@${d}` } })) };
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

// Ejecuta algo con variables de entorno temporales.
async function withEnv(values: Record<string, string>, fn: () => Promise<void>) {
  const previous = Object.keys(values).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, values);
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else Object.assign(process.env, { [key]: value });
    }
  }
}
const demoOn = { NODE_ENV: "test", DEMO_MODE: "on" };

test("las contraseñas generadas son largas y distintas", () => {
  const a = generateRandomPassword();
  assert.ok(a.length >= 32 && a.length <= 72);
  assert.notEqual(a, generateRandomPassword());
});

dbTest("ensureDemoUser falla sin demo o en producción y no crea nada", async () => {
  for (const env of [
    { ...demoOn, DEMO_MODE: "off" },
    { ...demoOn, VERCEL_ENV: "production" },
    { ...demoOn, NODE_ENV: "production" },
  ]) {
    await withEnv(env, async () => {
      await assert.rejects(ensureDemoUser("AGENT"));
    });
  }
  assert.equal(await prisma.user.count({ where: demoWhere }), 0);
});

dbTest("ensureDemoUser crea la cuenta con una contraseña distinta en cada creación", async () => {
  await withEnv(demoOn, async () => {
    const first = await ensureDemoUser("BUYER");
    await prisma.user.delete({ where: { id: first.id } });
    const second = await ensureDemoUser("BUYER");
    assert.notEqual(first.passwordHash, second.passwordHash);
    assert.equal((await ensureDemoUser("BUYER")).passwordHash, second.passwordHash);
  });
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

// ---------- Dominio antiguo ----------

dbTest("un administrador del dominio antiguo no sirve de verificador ni desactiva a otros", async () => {
  const real = await makeUser("ADMIN");
  const legacy = await makeUser("ADMIN", { legacy: true });
  await assert.rejects(
    secureDemoAccounts(prisma, {
      verifiedAdminEmail: legacy.email,
      verifiedAdminPassword: ADMIN_PASSWORD,
    }),
    DemoSecurityError,
  );
  await assert.rejects(setUserActive(legacy.id, real.id, false), AdminError);
  assert.equal((await reload(real.id)).active, true);
});

dbTest("inspect y secure cubren las cuentas de ambos dominios", async () => {
  const real = await makeUser("ADMIN");
  const accounts = [
    await makeUser("ADMIN", { legacy: true, sessions: 1 }),
    await makeUser("AGENT", { legacy: true, sessions: 1 }),
    await makeUser("ADMIN", { demo: true, sessions: 1 }),
    await makeUser("BUYER", { demo: true, sessions: 1 }),
  ];
  const state = await inspectDemoAccounts(prisma);
  assert.equal(state.demoAccounts.length, 4);
  assert.deepEqual(state.activeRealAdmins.map((a) => a.email), [real.email]);

  const { secured } = await secureDemoAccounts(prisma, {
    verifiedAdminEmail: real.email,
    verifiedAdminPassword: ADMIN_PASSWORD,
  });
  assert.equal(secured.length, 4);
  for (const account of accounts) {
    assert.equal((await reload(account.id)).active, false);
    assert.equal(await sessionsOf(account.id), 0);
  }
  assert.equal((await reload(real.id)).active, true);
});

// ---------- Recuperación administrativa ----------

// createReplacementAdmin mira TODOS los administradores de la base: estas
// pruebas exigen que no haya otros, cosa cierta en una base aislada.
async function skipIfForeignAdmins(t: { skip: (reason: string) => void }) {
  const foreign = await prisma.user.count({
    where: { role: "ADMIN", id: { notIn: created } },
  });
  if (foreign > 0) t.skip("la base tiene administradores ajenos a la prueba");
  return foreign > 0;
}

const replacement = (suffix: string) => `reemplazo-${RUN}-${suffix}@test.local`;
const recover = (suffix: string, lostAccessEmails?: string[]) =>
  createReplacementAdmin(prisma, { name: "Real", email: replacement(suffix), lostAccessEmails });
const replacementCount = () =>
  prisma.user.count({ where: { email: { startsWith: `reemplazo-${RUN}` } } });

for (const kind of ["demo", "legacy"] as const) {
  dbTest(`recuperación: todos los administradores son demo (${kind})`, async (t) => {
    if (await skipIfForeignAdmins(t)) return;
    const demo = await makeUser("ADMIN", { [kind]: true });
    const { email, password } = await recover(kind);
    const admin = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(admin.role, "ADMIN");
    assert.equal(await verifyPassword(password, admin.passwordHash), true);
    assert.equal((await reload(demo.id)).active, true, "no toca cuentas existentes");
    await assert.rejects(recover(`${kind}-otro`), DemoSecurityError);
    assert.equal((await inspectDemoAccounts(prisma)).activeRealAdmins.length, 1);
  });
}

dbTest("recuperación: el único administrador real está desactivado", async (t) => {
  if (await skipIfForeignAdmins(t)) return;
  const inactive = await makeUser("ADMIN", { active: false });
  const demo = await makeUser("ADMIN", { demo: true, sessions: 1 });
  const { email, password } = await recover("inactivo");

  const { secured } = await secureDemoAccounts(prisma, {
    verifiedAdminEmail: email,
    verifiedAdminPassword: password,
  });
  assert.deepEqual(secured, [demo.email]);
  assert.equal((await reload(demo.id)).active, false);
  const untouched = await reload(inactive.id);
  assert.equal(untouched.active, false, "no reactiva la cuenta antigua");
  assert.equal(untouched.passwordHash, inactive.passwordHash);
});

dbTest("recuperación: acceso perdido exige declarar todos los administradores activos", async (t) => {
  if (await skipIfForeignAdmins(t)) return;
  const first = await makeUser("ADMIN", { sessions: 1 });
  const second = await makeUser("ADMIN");
  const demo = await makeUser("ADMIN", { demo: true });
  for (const [i, lost] of [
    undefined,
    [],
    [first.email],
    [first.email, demo.email],
    [first.email, second.email, demo.email],
    [first.email, second.email, "nadie@test.local"],
  ].entries()) {
    await assert.rejects(recover(`no-${i}`, lost), DemoSecurityError, `caso ${i}`);
  }
  assert.equal(await replacementCount(), 0);

  const { email } = await recover("perdido", [second.email.toUpperCase(), ` ${first.email} `]);
  for (const before of [first, second]) {
    const now = await reload(before.id);
    assert.equal(now.active, true);
    assert.equal(now.passwordHash, before.passwordHash);
  }
  assert.equal(await sessionsOf(first.id), 1);
  const created_ = await prisma.user.findUniqueOrThrow({ where: { email } });
  const log = await prisma.auditLog.findFirstOrThrow({
    where: { action: "REPLACEMENT_ADMIN_CREATED", entityId: created_.id },
  });
  assert.deepEqual(
    (log.metadata as { declaredLostAccess: string[] }).declaredLostAccess.sort(),
    [first.email, second.email].sort(),
  );
});

dbTest("recuperación: nunca asciende cuentas existentes ni admite correos demo", async (t) => {
  if (await skipIfForeignAdmins(t)) return;
  await assert.rejects(recover("sin-admins"), /create-first-admin/);

  const demo = await makeUser("ADMIN", { demo: true });
  const agent = await makeUser("AGENT");
  const inactive = await makeUser("ADMIN", { active: false });
  for (const bad of [
    "x@propiedadconecta.test",
    "x@propertymatch.test",
    "x@sub.propertymatch.test",
    "x@propiedadconecta.test.",
    demo.email,
    agent.email,
    agent.email.toUpperCase(),
    inactive.email,
    "no-es-correo",
  ]) {
    await assert.rejects(
      createReplacementAdmin(prisma, { name: "Real", email: bad }),
      DemoSecurityError,
      bad,
    );
  }
  assert.equal((await reload(agent.id)).role, "AGENT");
  assert.equal((await reload(inactive.id)).active, false);
  // Declarar pérdida de acceso cuando no hay ninguno activo no coincide.
  await assert.rejects(recover("mal", [inactive.email]), DemoSecurityError);
});

// ---------- Concurrencia (PostgreSQL real) ----------

const ROUNDS = 15;

function realDbTest(name: string, fn: (t: Ctx) => Promise<void>) {
  dbTest(name, async (t) => {
    if (await singleSessionDatabase(prisma)) return t.skip("requiere un PostgreSQL real");
    await fn(t);
  });
}

const activeAmong = (ids: string[]) =>
  prisma.user.count({ where: { id: { in: ids }, active: true } });

realDbTest("desactivaciones cruzadas simultáneas: siempre queda uno", async () => {
  const a = await makeUser("ADMIN");
  const b = await makeUser("ADMIN");
  for (let i = 0; i < ROUNDS; i++) {
    await prisma.user.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { active: true } });
    const results = await Promise.allSettled([
      setUserActive(a.id, b.id, false),
      setUserActive(b.id, a.id, false),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, `ronda ${i}`);
    assert.ok(results.some((r) => r.status === "rejected" && r.reason instanceof AdminError));
    assert.equal(await activeAmong([a.id, b.id]), 1);
  }
});

realDbTest("desactivaciones en anillo entre cuatro: nunca quedan cero", async () => {
  const admins = [];
  for (let i = 0; i < 4; i++) admins.push(await makeUser("ADMIN"));
  const ids = admins.map((a) => a.id);
  for (let i = 0; i < ROUNDS; i++) {
    await prisma.user.updateMany({ where: { id: { in: ids } }, data: { active: true } });
    await Promise.allSettled(ids.map((id, j) => setUserActive(id, ids[(j + 1) % 4], false)));
    assert.ok((await activeAmong(ids)) >= 1, `ronda ${i}`);
  }
});

realDbTest("un administrador bloqueado por otra transacción hace esperar al segundo", async () => {
  const a = await makeUser("ADMIN");
  const b = await makeUser("ADMIN");
  const locked = gate();
  const release = gate();
  const holder = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE role = 'ADMIN' ORDER BY id FOR UPDATE`;
      await tx.user.update({ where: { id: b.id }, data: { active: false } });
      locked.open();
      await release.opened;
    },
    { timeout: 10_000 },
  );
  await locked.opened;
  let settled = false;
  const second = setUserActive(b.id, a.id, false).finally(() => {
    settled = true;
  });
  second.catch(() => {});
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(settled, false, "debe esperar al bloqueo");
  release.open();
  await holder;
  await assert.rejects(second, AdminError);
  assert.equal((await reload(a.id)).active, true);
});

realDbTest("asegurar mientras se desactiva al verificador: queda un administrador real", async () => {
  const verifier = await makeUser("ADMIN");
  const other = await makeUser("ADMIN");
  const demo = await makeUser("ADMIN", { demo: true });
  for (let i = 0; i < ROUNDS; i++) {
    await prisma.user.updateMany({
      where: { id: { in: [verifier.id, other.id, demo.id] } },
      data: { active: true },
    });
    const [secure] = await Promise.allSettled([
      secureDemoAccounts(prisma, {
        verifiedAdminEmail: verifier.email,
        verifiedAdminPassword: ADMIN_PASSWORD,
      }),
      setUserActive(other.id, verifier.id, false),
    ]);
    assert.ok((await activeAmong([verifier.id, other.id])) >= 1, `ronda ${i}`);
    assert.equal((await reload(demo.id)).active, secure.status !== "fulfilled");
  }
});

realDbTest("recuperaciones simultáneas crean un solo administrador", async (t) => {
  if (await skipIfForeignAdmins(t)) return;
  await makeUser("ADMIN", { demo: true });
  for (let i = 0; i < ROUNDS; i++) {
    const results = await Promise.allSettled(
      ["a", "b", "c", "d"].map((s) => recover(`${i}-${s}`)),
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, `ronda ${i}`);
    assert.equal(await replacementCount(), 1);
    const ids = (
      await prisma.user.findMany({ where: { email: { startsWith: `reemplazo-${RUN}` } } })
    ).map((u) => u.id);
    await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }
});
