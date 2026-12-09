// Comandos de Prisma: qué se admite, y la CLI real contra la base de pruebas, a
// través de un túnel y contra un host remoto. Ninguna de estas ejecuciones
// modifica datos: las que podrían hacerlo solo envían "SELECT 1".
import "dotenv/config";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { prisma } from "./db";
import { parseDatabaseTarget } from "./dbTarget";
import { resolveWriteDatasource } from "./prismaGuard";
import { classifyPrismaCommand, PrismaGuardError } from "./prismaPolicy";
import { requireLocalDatabase, singleSessionDatabase } from "./testHelpers";
import { openTunnel } from "./testTunnel";

const URL_ = process.env.DATABASE_URL!;
const REMOTE = "postgres://u:secreto-ficticio@base-remota.invalid/db?sslmode=require";
const OWN_CONFIG = resolve("prisma.config.ts");
const own = (path: string) => resolve(path) === OWN_CONFIG;
const classify = (line: string) => classifyPrismaCommand(line ? line.split(" ") : [], own);

let tunnel: Awaited<ReturnType<typeof openTunnel>>;
before(async () => {
  await requireLocalDatabase();
  tunnel = await openTunnel(URL_);
});
after(async () => {
  tunnel?.close();
  await prisma.$disconnect();
});

// ---------- Política ----------

test("los comandos que no tocan la base no exigen nada", () => {
  for (const line of ["", "generate", "validate", "format", "--version", "-h", "dev ls", "migrate dev --help"]) {
    assert.equal(classify(line).access, "none", line);
  }
});

test("solo migrate status es de lectura; el resto cuenta como escritura", () => {
  assert.equal(classify("migrate status").access, "read");
  for (const line of [
    "migrate dev --name x --create-only",
    "migrate deploy",
    "migrate reset --force",
    "migrate resolve --applied=x",
    "migrate diff --from-empty --to-schema prisma/schema.prisma --script",
    "db push --accept-data-loss",
    "db pull",
    "db execute --stdin",
    "db seed",
    "studio --port 5555",
  ]) {
    assert.equal(classify(line).access, "write", line);
  }
  assert.equal(classify("migrate dev").usesShadow, true);
  assert.equal(classify("migrate deploy").usesShadow, false);
});

test("se rechazan opciones que cambian el destino, comandos desconocidos y trucos", () => {
  for (const line of [
    "migrate deploy --url postgres://x",
    "migrate deploy --url=postgres://x",
    "db push --url postgres://x",
    "db push --schema otro.prisma",
    "migrate status --url postgres://x",
    "migrate diff --from-url postgres://x",
    "migrate diff --shadow-database-url postgres://x",
    "migrate deploy --config otro.config.ts",
    "migrate deploy --config=otro.config.ts",
    "migrate deploy --config",
    "db execute --stdin -- --help",
    "migrate dev -- --help",
    "--url postgres://x migrate deploy",
    "--config prisma.config.ts migrate deploy",
    "migrate",
    "db",
    "db drop",
    "bootstrap",
    "mcp",
    "init --db",
    "generate --sql",
    "algo-nuevo",
  ]) {
    assert.throws(() => classify(line), PrismaGuardError, line);
  }
  assert.doesNotThrow(() => classify("migrate deploy --config prisma.config.ts"));
});

// ---------- Destino de las escrituras ----------

const write = (line: string, env: Record<string, string>) =>
  resolveWriteDatasource(classify(line), env);

test("una base local demostrada se acepta y queda fijada a la dirección verificada", async () => {
  const asLocalhost = new URL(URL_);
  asLocalhost.hostname = "localhost";
  for (const url of [URL_, asLocalhost.toString()]) {
    const result = await write("db push", { DATABASE_URL: url });
    assert.match(new URL(result.url!).hostname, /^(127\.0\.0\.1|\[::1\])$/);
    assert.equal(new URL(result.url!).pathname, new URL(url).pathname);
    assert.equal(result.shadowDatabaseUrl, undefined);
  }
});

test("un túnel o un host remoto no admiten ningún comando de escritura", async () => {
  const connections = await tunnel.connections();
  for (const line of ["migrate dev", "migrate deploy", "migrate reset", "db push", "db execute", "studio"]) {
    await assert.rejects(write(line, { DATABASE_URL: tunnel.url }), /proceso "node"/, line);
    await assert.rejects(write(line, { DATABASE_URL: REMOTE }), PrismaGuardError, line);
  }
  await assert.rejects(write("db push", { DATABASE_URL: "no-es-una-url" }), Error);
  assert.equal(await tunnel.connections(), connections);
});

test("la base shadow se verifica y no puede ser la principal", async () => {
  const env = (shadow: string) => ({ DATABASE_URL: URL_, SHADOW_DATABASE_URL: shadow });
  await assert.rejects(write("migrate dev", env(URL_)), /misma base/);
  await assert.rejects(write("migrate dev", env(tunnel.url)), /proceso "node"/);
  await assert.rejects(write("migrate dev", env(REMOTE)), PrismaGuardError);
  // Un comando que no la usa no la recibe, sea cual sea.
  assert.equal((await write("db push", env(REMOTE))).shadowDatabaseUrl, undefined);
});

test("una shadow local distinta se acepta", async (t) => {
  if (await singleSessionDatabase(prisma)) return t.skip("requiere un PostgreSQL real");
  const shadow = new URL(URL_);
  shadow.pathname = "/postgres";
  assert.notEqual(parseDatabaseTarget(URL_).database, "postgres");
  const result = await write("migrate dev", {
    DATABASE_URL: URL_,
    SHADOW_DATABASE_URL: shadow.toString(),
  });
  assert.equal(new URL(result.shadowDatabaseUrl!).pathname, "/postgres");
});

// ---------- La CLI real ----------

const SELECT = "SELECT 1;";

function run(command: string[], url: string, extra: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: url,
    SHADOW_DATABASE_URL: "",
    ...extra,
  };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, command, {
    env,
    input: SELECT,
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: result.status, out: result.stdout + result.stderr };
}
const direct = (line: string, url: string, extra?: Record<string, string>) =>
  run([join("node_modules", "prisma", "build", "index.js"), ...line.split(" ")], url, extra);
const wrapped = (line: string, url: string, extra?: Record<string, string>) =>
  run(["--import", "tsx", join("scripts", "db.ts"), ...line.split(" ")], url, extra);

test("CLI: una escritura contra la base local funciona, directa y por npm", () => {
  for (const runner of [direct, wrapped]) {
    const { code, out } = runner("db execute --stdin", URL_);
    assert.equal(code, 0, out);
  }
});

// Directa, la rechaza prisma.config.ts; por npm, scripts/db.ts antes de llamar a
// Prisma. En ambos casos el túnel no llega a recibir ninguna conexión.
test("CLI: por un túnel se bloquea, directa y por npm, sin llegar a conectarse", async () => {
  const connections = await tunnel.connections();
  for (const line of ["db execute --stdin", "migrate deploy"]) {
    const blocked = direct(line, tunnel.url);
    assert.notEqual(blocked.code, 0, line);
    assert.match(blocked.out, /Comando de Prisma bloqueado[\s\S]*escucha el proceso "node"/);
    const refused = wrapped(line, tunnel.url);
    assert.notEqual(refused.code, 0, line);
    assert.match(refused.out, /^No se puede demostrar[^\n]*escucha el proceso "node"/m);
    assert.ok(!refused.out.includes("Loaded Prisma config"), "no debe llegar a Prisma");
  }
  assert.equal(await tunnel.connections(), connections);
});

test("CLI: npm run db:* tampoco consulta a través de un túnel; en local sí", async () => {
  const connections = await tunnel.connections();
  const through = wrapped("migrate status", tunnel.url);
  assert.notEqual(through.code, 0);
  assert.match(through.out, /escucha el proceso "node"/);
  assert.ok(!through.out.includes("migrations found"));
  assert.equal(await tunnel.connections(), connections);
  assert.match(wrapped("migrate status", URL_).out, /migrations found/);
});

// La lectura directa con `npx prisma` está permitida contra cualquier destino.
// Sirve además de control: el contador sí ve las conexiones que llegan.
test("CLI: `prisma migrate status` directo sí consulta a través del túnel", async () => {
  const connections = await tunnel.connections();
  assert.match(direct("migrate status", tunnel.url).out, /migrations found/);
  assert.ok((await tunnel.connections()) > connections);
});

test("CLI: contra un host remoto se bloquea sin intentar conectarse", () => {
  for (const runner of [direct, wrapped]) {
    for (const line of ["db execute --stdin", "migrate deploy", "db push", "migrate reset --force"]) {
      const { code, out } = runner(line, REMOTE);
      assert.notEqual(code, 0, line);
      assert.match(out, /bloqueado|no es local/, line);
      assert.ok(!out.includes("secreto-ficticio"));
      assert.ok(!/ENOTFOUND|getaddrinfo|P1001/.test(out), line);
    }
  }
});

test("CLI: ningún argumento alternativo cambia el destino", () => {
  for (const line of [
    `db execute --stdin --url ${tunnel.url}`,
    "db execute --stdin --schema prisma/schema.prisma",
    "db execute --stdin -- --help",
  ]) {
    for (const runner of [direct, wrapped]) {
      const { code, out } = runner(line, URL_);
      assert.notEqual(code, 0, line);
      assert.match(out, /rechazado/, line);
    }
  }
  const other = wrapped("db execute --stdin --config otro.config.ts", URL_);
  assert.notEqual(other.code, 0);
  assert.match(other.out, /No se admite --config/);
});

test("CLI: ninguna variable de entorno abre el paso", async () => {
  const connections = await tunnel.connections();
  const fake = mkdtempSync(join(tmpdir(), "falso-"));
  try {
    const marker = join(fake, "usadas");
    for (const tool of ["lsof", "ps"]) {
      writeFileSync(join(fake, tool), `#!/bin/sh\necho ${tool} >> "${marker}"\n`);
      chmodSync(join(fake, tool), 0o755);
    }
    const forged = {
      PATH: `${fake}:${process.env.PATH}`,
      HOME: fake,
      VERCEL: "1",
      VERCEL_ENV: "production",
      NODE_ENV: "production",
      CI: "true",
      ALLOW_REMOTE_DATABASE: "1",
      SKIP_PRISMA_GUARD: "1",
      PRISMA_SKIP_GUARD: "1",
      PGHOST: "localhost",
    };
    for (const url of [tunnel.url, REMOTE]) {
      const { code, out } = direct("migrate deploy", url, forged);
      assert.notEqual(code, 0);
      assert.match(out, /Comando de Prisma bloqueado/);
    }
    assert.equal(existsSync(marker), false);
    assert.equal(await tunnel.connections(), connections);
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
});
