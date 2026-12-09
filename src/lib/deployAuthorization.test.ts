// Despliegue a producción: identidad firmada por Vercel, autorización firmada de
// migraciones y paso de migraciones del build. No se conecta a nada que no sea
// la base local de pruebas; las claves de Vercel se simulan.
import "dotenv/config";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "./db";
import {
  assertAuthorized,
  assertProductionMigrationAllowed,
  AUTHORIZATION_FILE,
  canonicalDestination,
  decideBuildMigrations,
  generateDeployKey,
  isVercelBuildImage,
  migrationChecksums,
  pendingMigrations,
  signAuthorization,
  signedContent,
  VALIDITY_HOURS,
  type Authorization,
  type BuildHost,
} from "./deployAuthorization";
import { PrismaGuardError } from "./prismaPolicy";
import { requireLocalDatabase } from "./testHelpers";
import { openTunnel } from "./testTunnel";
import { VERCEL_ISSUER, verifyVercelToken } from "./vercelIdentity";

const scratch = mkdtempSync(join(tmpdir(), "despliegue-"));
let tunnel: Awaited<ReturnType<typeof openTunnel>>;
before(async () => {
  await requireLocalDatabase();
  tunnel = await openTunnel(process.env.DATABASE_URL!);
});
after(async () => {
  tunnel?.close();
  rmSync(scratch, { recursive: true, force: true });
  await prisma.$disconnect();
});

const REMOTE = "postgres://u:secreto-ficticio@base-remota.invalid/db?sslmode=require";
const VERCEL: BuildHost = {
  platform: "linux",
  osRelease: 'NAME="Amazon Linux"\nVERSION="2023"\nID="amzn"\nID_LIKE="fedora"\n',
};
const MAC: BuildHost = { platform: "darwin", osRelease: null };
const UBUNTU: BuildHost = { platform: "linux", osRelease: "ID=ubuntu\nID_LIKE=debian\n" };
const production = { VERCEL: "1", VERCEL_ENV: "production", DATABASE_URL: REMOTE };

// ---------- Destino y autorización ----------

test("el destino canónico no incluye credenciales y distingue bases", () => {
  assert.equal(canonicalDestination(REMOTE), "base-remota.invalid:5432/db");
  assert.equal(canonicalDestination("postgresql://A.Example:6543/x"), "a.example:6543/x");
  assert.equal(canonicalDestination("postgres://u:p@h/db?schema=otro"), "h:5432/db?schema=otro");
  for (const bad of [
    "postgres://h/db?host=otro",
    "postgres://h/db?dbname=otra",
    "postgres://h/db?port=1",
    "postgres://h/db?user=x",
    "postgres://h",
    "no-es-url",
  ]) {
    assert.throws(() => canonicalDestination(bad), PrismaGuardError, bad);
  }
});

// ---------- Autorización firmada ----------

const PASSPHRASE = "contraseña-ficticia-de-prueba";
const key = generateDeployKey(PASSPHRASE);
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-11-30T12:00:00Z");
const checksums = { a: "sha256:1", b: "sha256:2" };
const destination = "h:5432/db";
const PROJECT = "prj_pruebas";
const signed = (over: Partial<Parameters<typeof signAuthorization>[0]> = {}) =>
  signAuthorization({
    destination,
    projectId: PROJECT,
    migrations: { ...checksums },
    privatePem: key.privatePem,
    passphrase: PASSPHRASE,
    now: NOW,
    ...over,
  });
const check = (over: Partial<Parameters<typeof assertAuthorized>[0]> = {}) =>
  assertAuthorized({
    authorization: signed(),
    publicKey: key.publicKey,
    destination,
    projectId: PROJECT,
    pending: ["a", "b"],
    checksums,
    now: NOW + HOUR,
    ...over,
  });

test("la clave privada se guarda cifrada y exige su contraseña", () => {
  assert.match(key.privatePem, /BEGIN ENCRYPTED PRIVATE KEY/);
  assert.throws(() => signed({ passphrase: "otra-contraseña-larga" }), /contraseña/);
});

test("solo vale para exactamente lo pendiente, ese destino y ese proyecto", () => {
  assert.doesNotThrow(() => check());
  assert.doesNotThrow(() => check({ pending: ["b", "a"] }));
  assert.throws(() => check({ authorization: null }), /sin autorización/);
  assert.throws(() => check({ destination: "h:5432/otra" }), /otra base/);
  assert.throws(() => check({ projectId: "prj_otro" }), /otro proyecto/);
  // Ni de más ni de menos: una autorización antigua no sirve para otro estado.
  for (const pending of [["a"], ["b"], ["a", "b", "c"], ["c"]]) {
    assert.throws(() => check({ pending }), /no coincide con lo pendiente/, pending.join());
  }
  assert.throws(
    () => check({ checksums: { ...checksums, b: "sha256:cambiado" } }),
    /modificadas/,
  );
});

test("caduca, y no puede firmarse para antes de tiempo ni por más plazo", () => {
  assert.doesNotThrow(() => check({ now: NOW + VALIDITY_HOURS * HOUR }));
  assert.throws(() => check({ now: NOW + VALIDITY_HOURS * HOUR + 1 }), /caducó/);
  assert.throws(() => check({ now: NOW - HOUR }), /caducó/);
  // Firmada a mano con la clave correcta, pero por un año.
  const long = { ...signed(), expiresAt: new Date(NOW + 365 * 24 * HOUR).toISOString() };
  const privateKey = createPrivateKey({ key: key.privatePem, passphrase: PASSPHRASE });
  long.signature = sign(null, signedContent(long), privateKey).toString("base64");
  assert.throws(() => check({ authorization: long }), /caducó/);
});

test("cualquier modificación del archivo invalida la firma", () => {
  const original = signed();
  const changes: Partial<Authorization>[] = [
    { migrations: { ...checksums, c: "sha256:3" } },
    { migrations: { a: "sha256:1" } },
    { migrations: { ...checksums, b: "sha256:otra" } },
    { target: signed({ destination: "otro:5432/db" }).target },
    { projectId: "prj_otro" },
    { issuedAt: new Date(NOW + HOUR).toISOString() },
    { expiresAt: new Date(NOW + 71 * HOUR).toISOString() },
    { signature: signed({ now: NOW + 1 }).signature },
    { signature: "" },
  ];
  for (const change of changes) {
    assert.throws(
      () => check({ authorization: { ...original, ...change } }),
      /firma/,
      JSON.stringify(change),
    );
  }
});

test("sin la clave pública configurada, o con otra clave, no vale", () => {
  assert.throws(() => check({ publicKey: undefined }), /DEPLOY_AUTH_PUBLIC_KEY/);
  assert.throws(() => check({ publicKey: "no-es-una-clave" }), /firma/);
  assert.throws(() => check({ publicKey: generateDeployKey(PASSPHRASE).publicKey }), /firma/);
});

// ---------- Identidad firmada por Vercel ----------

const vercelKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ISSUER = `${VERCEL_ISSUER}/equipo-de-pruebas`;
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

function token(
  claims: Record<string, unknown> = {},
  { header = {}, privateKey = vercelKey.privateKey } = {},
) {
  const seconds = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "RS256", kid: "k1", ...header })}.${encode({
    iss: ISSUER,
    project_id: PROJECT,
    environment: "production",
    nbf: seconds,
    exp: seconds + 3600,
    ...claims,
  })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}`;
}

// Simula lo que publica Vercel y anota cada descarga.
function published(jwksUri = `${ISSUER}/.well-known/jwks`) {
  const calls: string[] = [];
  const fetchJson = async (url: string) => {
    calls.push(url);
    return url.endsWith("openid-configuration")
      ? { jwks_uri: jwksUri }
      : { keys: [{ ...vercelKey.publicKey.export({ format: "jwk" }), kid: "k1" }] };
  };
  return { calls, fetchJson };
}

test("se acepta un token firmado con las claves que publica Vercel", async () => {
  const vercel = published();
  assert.deepEqual(await verifyVercelToken(token(), vercel), {
    projectId: PROJECT,
    environment: "production",
  });
  assert.ok(vercel.calls.every((url) => url.startsWith(`${VERCEL_ISSUER}/`)));
});

test("se rechazan los tokens falsos, caducados o incompletos", async () => {
  const seconds = Math.floor(Date.now() / 1000);
  const good = token();
  const cases: [string, string | undefined][] = [
    ["ausente", undefined],
    ["vacío", ""],
    ["sin formato", "abc"],
    ["firmado con otra clave", token({}, { privateKey: stranger.privateKey })],
    ["contenido cambiado", good.replace(/\.[^.]+\./, `.${encode({ iss: ISSUER, project_id: "x" })}.`)],
    ["sin firma", `${good.split(".").slice(0, 2).join(".")}.`],
    ["alg none", token({}, { header: { alg: "none" } })],
    ["alg HS256", token({}, { header: { alg: "HS256" } })],
    ["clave desconocida", token({}, { header: { kid: "k2" } })],
    ["caducado", token({ exp: seconds - 600 })],
    ["aún no válido", token({ nbf: seconds + 600 })],
    ["sin proyecto", token({ project_id: undefined })],
    ["sin entorno", token({ environment: undefined })],
  ];
  for (const [label, value] of cases) {
    await assert.rejects(verifyVercelToken(value, published()), PrismaGuardError, label);
  }
});

test("las claves solo se descargan de Vercel", async () => {
  for (const iss of [
    "https://oidc.vercel.com.ejemplo.invalid",
    "https://ejemplo.invalid",
    "http://oidc.vercel.com",
    `${VERCEL_ISSUER}/a/b`,
    `${VERCEL_ISSUER}@ejemplo.invalid`,
    undefined,
  ]) {
    const vercel = published();
    await assert.rejects(verifyVercelToken(token({ iss }), vercel), /emisor/, String(iss));
    assert.deepEqual(vercel.calls, [], String(iss));
  }
  const elsewhere = published("https://ejemplo.invalid/jwks");
  await assert.rejects(verifyVercelToken(token(), elsewhere), /no las publica Vercel/);
  assert.equal(elsewhere.calls.length, 1);
  await assert.rejects(
    verifyVercelToken(token(), {
      fetchJson: async () => {
        throw new Error("sin red");
      },
    }),
    /no se pudieron descargar/,
  );
});

// ---------- Entorno de build ----------

test("solo la imagen de build de Vercel cuenta como tal", () => {
  assert.equal(isVercelBuildImage(VERCEL), true);
  assert.equal(isVercelBuildImage({ platform: "linux", osRelease: "ID=amzn\n" }), true);
  for (const host of [MAC, UBUNTU, { platform: "darwin", osRelease: 'ID="amzn"' }, { platform: "linux", osRelease: 'ID_LIKE="amzn"' }]) {
    assert.equal(isVercelBuildImage(host), false, JSON.stringify(host));
  }
});

test("las migraciones solo se plantean en producción dentro de Vercel", () => {
  assert.equal(decideBuildMigrations(production, VERCEL).plan, "migrate-production");
  for (const env of [{}, { DATABASE_URL: REMOTE }, { VERCEL: "1", VERCEL_ENV: "preview" }, { VERCEL_ENV: "development" }]) {
    assert.equal(decideBuildMigrations(env, MAC).plan, "skip", JSON.stringify(env));
  }
  // Variables que dicen "producción" fuera de Vercel: error, nada se aplica.
  for (const host of [MAC, UBUNTU]) {
    assert.throws(() => decideBuildMigrations(production, host), /fuera del build de Vercel/);
  }
  assert.throws(() => decideBuildMigrations({ ...production, VERCEL: "" }, VERCEL), PrismaGuardError);
  assert.throws(() => decideBuildMigrations({ ...production, DATABASE_URL: "" }, VERCEL), /DATABASE_URL/);
  // Vercel sin variables de sistema: se avisa en lugar de omitir en silencio.
  assert.throws(() => decideBuildMigrations({ VERCEL: "1" }, VERCEL), /variables de sistema/);
});

test("fuera de Vercel no se comprueba el token ni se consulta la base", async () => {
  const vercel = published();
  const connections = await tunnel.connections();
  const env = { ...production, DATABASE_URL: tunnel.url, VERCEL_OIDC_TOKEN: token() };
  await assert.rejects(
    assertProductionMigrationAllowed(env, MAC, vercel),
    /fuera del build de Vercel/,
  );
  await assert.rejects(
    assertProductionMigrationAllowed({ DATABASE_URL: tunnel.url }, VERCEL, vercel),
    PrismaGuardError,
  );
  assert.deepEqual(vercel.calls, []);
  assert.equal(await tunnel.connections(), connections);
});

// Aunque el equipo parezca el build de Vercel y las variables lo digan.
test("sin un token de producción auténtico no se llega a conectar", async () => {
  const connections = await tunnel.connections();
  for (const [label, value] of [
    ["sin token", undefined],
    ["falso", token({}, { privateKey: stranger.privateKey })],
    ["preview", token({ environment: "preview" })],
    ["desarrollo", token({ environment: "development" })],
  ] as const) {
    const env = { ...production, DATABASE_URL: tunnel.url, VERCEL_OIDC_TOKEN: value };
    await assert.rejects(
      assertProductionMigrationAllowed(env, VERCEL, published()),
      PrismaGuardError,
      label,
    );
  }
  assert.equal(await tunnel.connections(), connections);
});

test("con token y autorización válidos se permiten exactamente las pendientes", async () => {
  // Un esquema que no existe: para esta base todas están pendientes.
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set("schema", "prueba_sin_migrar");
  const checksums = migrationChecksums();
  const file = join(scratch, "autorizacion.json");
  const env = {
    ...production,
    DATABASE_URL: url.toString(),
    VERCEL_OIDC_TOKEN: token(),
    DEPLOY_AUTH_PUBLIC_KEY: key.publicKey,
  };
  const attempt = (over: Record<string, string> = {}) =>
    assertProductionMigrationAllowed({ ...env, ...over }, VERCEL, {
      ...published(),
      authorizationFile: file,
    });
  const write = (migrations: Record<string, string>) =>
    writeFileSync(
      file,
      JSON.stringify(
        signed({
          destination: canonicalDestination(url.toString()),
          migrations,
          now: Date.now(),
        }),
      ),
    );

  await assert.rejects(attempt(), /sin autorización/);
  write(checksums);
  assert.deepEqual(await attempt(), Object.keys(checksums));
  await assert.rejects(
    attempt({ VERCEL_OIDC_TOKEN: token({ project_id: "prj_ajeno" }) }),
    /otro proyecto/,
  );
  await assert.rejects(attempt({ DEPLOY_AUTH_PUBLIC_KEY: "" }), /DEPLOY_AUTH_PUBLIC_KEY/);
  write(Object.fromEntries(Object.entries(checksums).slice(1)));
  await assert.rejects(attempt(), /no coincide con lo pendiente/);
  writeFileSync(file, JSON.stringify({ version: 1, target: "x", migrations: checksums }));
  await assert.rejects(attempt(), /formato/);
});

// ---------- Migraciones pendientes (solo lectura) ----------

test("las pendientes se calculan sin modificar la base", async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set("schema", "prueba_despliegue");
  const checksums = { uno: "x", dos: "x", tres: "x", cuatro: "x" };
  const tables = () =>
    prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM information_schema.tables`;

  const before = await tables();
  assert.deepEqual(await pendingMigrations(url.toString(), checksums), Object.keys(checksums));
  assert.deepEqual(await tables(), before);

  await prisma.$executeRawUnsafe(`CREATE SCHEMA prueba_despliegue`);
  try {
    await prisma.$executeRawUnsafe(`CREATE TABLE prueba_despliegue._prisma_migrations
      (migration_name text, finished_at timestamp, rolled_back_at timestamp)`);
    await prisma.$executeRawUnsafe(`INSERT INTO prueba_despliegue._prisma_migrations VALUES
      ('uno', now(), NULL), ('dos', NULL, NULL), ('tres', now(), now())`);
    assert.deepEqual(await pendingMigrations(url.toString(), checksums), ["dos", "tres", "cuatro"]);
  } finally {
    await prisma.$executeRawUnsafe(`DROP SCHEMA prueba_despliegue CASCADE`);
  }
});

test("las huellas cubren todas las migraciones del repositorio", () => {
  const checksums = migrationChecksums();
  assert.ok(Object.keys(checksums).includes("20261130120000_add_evidence_files"));
  assert.ok(Object.values(checksums).every((v) => /^sha256:[0-9a-f]{64}$/.test(v)));
});

// ---------- Los scripts reales ----------

function script(name: string, env: Record<string, string | undefined>, args: string[] = []) {
  const clean: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "VERCEL", "VERCEL_ENV"]) delete clean[key];
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", join("scripts", name), ...args],
    { env: { ...clean, ...env } as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 },
  );
  return { code: result.status, out: result.stdout + result.stderr };
}
const noConnection = (out: string) =>
  assert.ok(!/ENOTFOUND|getaddrinfo|secreto-ficticio/.test(out), out);

test("build fuera de producción: omite las migraciones sin conectarse", () => {
  for (const env of [{}, { VERCEL: "1", VERCEL_ENV: "preview" }, { VERCEL_ENV: "development" }]) {
    for (const url of [REMOTE, process.env.DATABASE_URL!]) {
      const { code, out } = script("deploy-migrations.ts", { ...env, DATABASE_URL: url });
      assert.equal(code, 0, out);
      assert.match(out, /Migraciones omitidas/);
      noConnection(out);
    }
  }
});

test("build que se declara de producción fuera de Vercel: falla sin conectarse", () => {
  for (const env of [{ VERCEL_ENV: "production" }, { VERCEL: "1", VERCEL_ENV: "production", CI: "1" }]) {
    for (const url of [REMOTE, process.env.DATABASE_URL!]) {
      const { code, out } = script("deploy-migrations.ts", { ...env, DATABASE_URL: url });
      assert.equal(code, 1);
      assert.match(out, /fuera del build de Vercel/);
      noConnection(out);
    }
  }
});

test("variables y archivos falsificados no sirven fuera de Vercel", async () => {
  const connections = await tunnel.connections();
  const { code, out } = script("deploy-migrations.ts", {
    VERCEL: "1",
    VERCEL_ENV: "production",
    VERCEL_OIDC_TOKEN: token(),
    DEPLOY_AUTH_PUBLIC_KEY: key.publicKey,
    DATABASE_URL: tunnel.url,
  });
  assert.equal(code, 1);
  assert.match(out, /fuera del build de Vercel/);
  assert.equal(await tunnel.connections(), connections);
});

test("autorizar un despliegue exige una terminal y migraciones existentes", () => {
  const before = existsSync(AUTHORIZATION_FILE);
  for (const args of [[], ["no-existe"]]) {
    const { code, out } = script("authorize-deploy.ts", {}, args);
    assert.equal(code, 1, args.join(" "));
    assert.match(out, /Indica las migraciones/);
  }
  const { code, out } = script("authorize-deploy.ts", {}, ["20261130120000_add_evidence_files"]);
  assert.equal(code, 1);
  assert.match(out, /terminal interactiva/);
  assert.equal(existsSync(AUTHORIZATION_FILE), before);
});

test("crear la clave exige una terminal y una ruta fuera del repositorio", () => {
  const path = join(scratch, "clave.pem");
  const piped = script("deploy-keygen.ts", {}, [`--key=${path}`]);
  assert.equal(piped.code, 1);
  assert.match(piped.out, /terminal interactiva/);
  assert.equal(existsSync(path), false);
  const inside = script("deploy-keygen.ts", {}, ["--key=prisma/clave.pem"]);
  assert.equal(inside.code, 1);
  assert.match(inside.out, /dentro del repositorio/);
  assert.equal(existsSync("prisma/clave.pem"), false);
});
