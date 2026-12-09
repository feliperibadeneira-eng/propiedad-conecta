// Los scripts de administradores ejecutados de verdad: validación del destino,
// de los argumentos y rechazo de túneles. La contraseña oculta de `secure`
// necesita una terminal y no se prueba aquí.
import "dotenv/config";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { generateRandomPassword } from "../secrets";
import { describeTarget, parseDatabaseTarget } from "../dbTarget";
import { requireLocalDatabase } from "../testHelpers";
import { openTunnel } from "../testTunnel";

const RUN = Date.now().toString(36);
const URL_ = process.env.DATABASE_URL!;
const destination = describeTarget(parseDatabaseTarget(URL_));
const newAdmin = `cli-${RUN}-nuevo@test.local`;

const SECURE = "prisma/secure-demo-accounts.ts";
const FIRST = "prisma/create-first-admin.ts";

function cli(args: string[], url = URL_, script = SECURE) {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: url };
  delete env.NODE_TEST_CONTEXT;
  delete env.PGOPTIONS;
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", script, ...args],
    { env, encoding: "utf8", timeout: 60_000 },
  );
  return { code: result.status, out: result.stdout + result.stderr };
}

before(requireLocalDatabase);
after(async () => {
  const users = await prisma.user.findMany({ where: { email: { startsWith: `cli-${RUN}` } } });
  const ids = users.map((u) => u.id);
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

test("rechaza destinos ambiguos o inseguros antes de conectarse", () => {
  const cases: [string, RegExp][] = [
    [`${URL_}${URL_.includes("?") ? "&" : "?"}host=otro.invalid`, /parámetro no permitido "host"/],
    ["postgres://u:secreto-ficticio@base.invalid/db", /sslmode/],
    ["postgres://u:secreto-ficticio@localhost", /nombre de la base/],
  ];
  for (const [url, message] of cases) {
    const { code, out } = cli([], url);
    assert.equal(code, 1);
    assert.match(out, message);
    assert.ok(!out.includes("secreto-ficticio"));
    assert.ok(!out.includes("Cuentas demo"));
  }
});

test("rechaza argumentos desconocidos o sobrantes", () => {
  for (const args of [
    ["--confirm-host=localhost"],
    ["--appply"],
    ["--confirm-target"],
    ["borrar"],
    ["inspect", "extra"],
    ["secure", "extra"],
  ]) {
    assert.equal(cli(args).code, 1, args.join(" "));
  }
});

test("inspect muestra el destino completo y no escribe", async () => {
  const before = await prisma.user.count();
  const { code, out } = cli([]);
  assert.equal(code, 0, out);
  assert.ok(out.includes(`Destino: ${destination}`));
  assert.equal(await prisma.user.count(), before);
});

test("crear un administrador exige confirmar el destino exacto", async (t) => {
  if ((await prisma.user.count({ where: { role: "ADMIN" } })) > 0) {
    return t.skip("la base tiene administradores previos");
  }
  await prisma.user.create({
    data: {
      email: `cli-${RUN}-demo@propertymatch.test`,
      passwordHash: await hashPassword(generateRandomPassword()),
      name: "Demo",
      role: "ADMIN",
    },
  });
  const base = ["create-admin", "Nombre", newAdmin];

  const simulated = cli(base);
  assert.equal(simulated.code, 0);
  assert.match(simulated.out, /Simulación/);

  const target = parseDatabaseTarget(URL_);
  for (const wrong of [
    undefined,
    target.host,
    describeTarget({ ...target, database: "otra" }),
    describeTarget({ ...target, port: target.port + 1 }),
    describeTarget({ ...target, user: "otro" }),
  ]) {
    const args = [...base, "--apply", ...(wrong ? [`--confirm-target=${wrong}`] : [])];
    assert.equal(cli(args).code, 1, String(wrong));
  }
  assert.equal(await prisma.user.count({ where: { email: newAdmin } }), 0);

  const applied = cli([...base, "--apply", `--confirm-target=${destination}`]);
  assert.equal(applied.code, 0, applied.out.replace(/Contraseña.*/g, "Contraseña: [oculta]"));
  assert.equal(await prisma.user.count({ where: { email: newAdmin, role: "ADMIN" } }), 1);
});

// ---------- Túneles y bases remotas ----------

const redacted = (out: string) => out.replace(/Contraseña[^\n]*/g, "Contraseña: [oculta]");
const admins = () => prisma.user.count({ where: { role: "ADMIN" } });

// Argumentos que escribirían, con el destino correctamente confirmado.
const writingRuns = (url: string, email: string): [string, string[]][] => {
  const confirm = `--confirm-target=${describeTarget(parseDatabaseTarget(url))}`;
  return [
    [FIRST, ["Nombre", email, "--apply", confirm]],
    [SECURE, ["create-admin", "Nombre", email, "--apply", confirm]],
    [SECURE, ["secure", `--verified-admin=${email}`, "--apply", confirm]],
  ];
};

test("a través de un túnel ningún script escribe, aunque se confirme el destino", async () => {
  const tunnel = await openTunnel(URL_);
  try {
    const before = await admins();
    for (const [script, args] of writingRuns(tunnel.url, `cli-${RUN}-tunel@test.local`)) {
      const { code, out } = cli(args, tunnel.url, script);
      assert.equal(code, 1, `${script} ${args[0]}`);
      assert.match(out, /No se puede demostrar[\s\S]*proceso "node"/);
      assert.ok(!out.includes("Administrador creado"));
    }
    assert.equal(await admins(), before);
    // Mirar sí se permite: es de solo lectura.
    assert.equal(cli([], tunnel.url).code, 0);
  } finally {
    tunnel.close();
  }
});

test("en una base remota ningún script escribe, aunque se confirme el destino", () => {
  const remote = "postgres://u:secreto-ficticio@base-remota.invalid/db?sslmode=require";
  for (const [script, args] of writingRuns(remote, `cli-${RUN}-remota@test.local`)) {
    const { code, out } = cli(args, remote, script);
    assert.equal(code, 1, `${script} ${args[0]}`);
    // Se niega por el host, antes de intentar conectarse.
    assert.match(out, /host no es local/);
    assert.ok(!out.includes("secreto-ficticio"));
    assert.ok(!/ENOTFOUND|getaddrinfo/.test(out));
  }
});

// ---------- create-first-admin.ts ----------

const first = (args: string[], url = URL_) => cli(args, url, FIRST);
const firstEmail = `cli-${RUN}-primero@test.local`;

test("primer administrador: rechaza destinos y argumentos no válidos", () => {
  for (const url of [
    `${URL_}${URL_.includes("?") ? "&" : "?"}host=otro.invalid`,
    "postgres://u:secreto-ficticio@base.invalid/db",
  ]) {
    const { code, out } = first(["Nombre", firstEmail], url);
    assert.equal(code, 1);
    assert.ok(!out.includes("secreto-ficticio"));
  }
  for (const args of [
    [],
    ["Nombre"],
    ["Nombre", "no-es-correo"],
    ["Nombre", firstEmail, "extra"],
    ["Nombre", firstEmail, "--force"],
    ["Nombre", firstEmail, "--apply"],
    ["Nombre", firstEmail, "--apply", "--confirm-target=localhost"],
  ]) {
    assert.equal(first(args).code, 1, args.join(" "));
  }
});

test("primer administrador: simula, crea una sola vez y no sobrescribe nada", async (t) => {
  await prisma.auditLog.deleteMany({
    where: { user: { email: { startsWith: `cli-${RUN}` } } },
  });
  await prisma.user.deleteMany({ where: { email: { startsWith: `cli-${RUN}` } } });
  if ((await admins()) > 0) return t.skip("la base tiene administradores previos");
  const apply = ["Nombre", firstEmail, "--apply", `--confirm-target=${destination}`];

  const simulated = first(["Nombre", firstEmail]);
  assert.equal(simulated.code, 0, simulated.out);
  assert.match(simulated.out, /Simulación/);
  assert.equal(await admins(), 0);

  const created = first(apply);
  assert.equal(created.code, 0, redacted(created.out));
  assert.equal(await prisma.user.count({ where: { email: firstEmail, role: "ADMIN" } }), 1);

  const hash = (await prisma.user.findUniqueOrThrow({ where: { email: firstEmail } })).passwordHash;
  for (const args of [apply, ["Otro", `cli-${RUN}-segundo@test.local`, ...apply.slice(2)]]) {
    const again = first(args);
    assert.equal(again.code, 1);
    assert.match(again.out, /Ya existe un administrador/);
  }
  assert.equal(await admins(), 1);
  assert.equal(
    (await prisma.user.findUniqueOrThrow({ where: { email: firstEmail } })).passwordHash,
    hash,
  );
});
