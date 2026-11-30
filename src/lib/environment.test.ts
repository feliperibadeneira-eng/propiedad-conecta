// Entorno local, destino de la base de datos y protección de las pruebas.
// No abre ninguna conexión.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  assertEncryptedIfRemote,
  describeTarget,
  isLocalDatabaseUrl,
  parseDatabaseTarget,
} from "./dbTarget";
import { assertDriverResolvesTarget } from "./dbDriverCheck";
import { isLocalEnvironment } from "./environment";
import { isBlockedDemoAccount, isDemoEmail, isDemoModeEnabled } from "./demoMode";
import { getEvidenceStorage, isEvidenceStorageAvailable, StorageNotConfiguredError } from "./storage";
import { assertSafeTestDatabase, isTestProcess } from "./testDatabaseGuard";

const LOCAL = "postgres://u:p@localhost:5432/db";
const REMOTE = "postgres://u:p@ep-algo.neon.tech/db?sslmode=require";
const local = { NODE_ENV: "development", DATABASE_URL: LOCAL };

// ---------- Destino de la base ----------

test("el destino incluye usuario, host, puerto y base", () => {
  assert.equal(describeTarget(parseDatabaseTarget(LOCAL)), "u@localhost:5432/db");
  assert.equal(
    describeTarget(parseDatabaseTarget("postgresql://a%40b:p@db.example.com:6543/otra?sslmode=require")),
    "a@b@db.example.com:6543/otra",
  );
});

test("se rechazan URL ambiguas o que cambian el destino", () => {
  const bad = [
    undefined,
    "",
    "mysql://u:p@localhost/db",
    "postgres://localhost/db",
    "postgres://u:p@localhost",
    "postgres://u:p@localhost/",
    "postgres://u:p@localhost/a/b",
    "postgres://u:p@/db",
    "postgres://u:p@uno.example.com,dos.example.com/db",
    "postgres://u:p@localhost/db#x",
    "postgres://u:p@localhost/db ",
    `${LOCAL}?host=otro.example`,
    `${LOCAL}?h%6Fst=otro.example`,
    `${LOCAL}?hostaddr=10.0.0.1`,
    `${LOCAL}?port=6000`,
    `${LOCAL}?user=otro`,
    `${LOCAL}?password=x`,
    `${LOCAL}?dbname=otra`,
    `${LOCAL}?database=otra`,
    `${LOCAL}?options=-csearch_path%3Dx`,
    `${LOCAL}?schema=otro`,
    `${LOCAL}?service=x`,
    `${LOCAL}?sslmode=require&sslmode=disable`,
  ];
  for (const url of bad) {
    assert.throws(() => parseDatabaseTarget(url), Error, String(url));
    assert.equal(isLocalDatabaseUrl(url), false, String(url));
  }
});

test("los errores no repiten la URL ni la contraseña", () => {
  assert.throws(
    () => parseDatabaseTarget("postgres://u:secreto-ficticio@localhost/db?host=x"),
    (e: Error) => !e.message.includes("secreto-ficticio"),
  );
});

test("solo localhost, 127.0.0.1 y ::1 son locales", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    assert.equal(isLocalDatabaseUrl(`postgres://u:p@${host}:5432/db`), true, host);
  }
  for (const url of [REMOTE, "postgres://u:p@localhost.example.com/db", "postgres://u:p@0.0.0.0/db"]) {
    assert.equal(isLocalDatabaseUrl(url), false, url);
  }
});

test("una base remota exige cifrado", () => {
  assert.doesNotThrow(() => assertEncryptedIfRemote(parseDatabaseTarget(LOCAL)));
  assert.doesNotThrow(() => assertEncryptedIfRemote(parseDatabaseTarget(REMOTE)));
  for (const mode of ["", "?sslmode=disable", "?sslmode=prefer", "?sslmode=no-verify"]) {
    const target = parseDatabaseTarget(`postgres://u:p@db.example.com/db${mode}`);
    assert.throws(() => assertEncryptedIfRemote(target), /cifrado|sslmode/);
  }
});

test("el controlador debe resolver el mismo destino, sin PGOPTIONS", () => {
  for (const url of [LOCAL, "postgres://u:p@[::1]:5433/db?sslmode=disable"]) {
    assert.doesNotThrow(() => assertDriverResolvesTarget(url, parseDatabaseTarget(url)));
  }
  const target = parseDatabaseTarget(LOCAL);
  assert.throws(() => assertDriverResolvesTarget(`${LOCAL}?host=otro.example`, target), /distinto/);
  const previous = process.env.PGOPTIONS;
  process.env.PGOPTIONS = "-c search_path=otro";
  try {
    assert.throws(() => assertDriverResolvesTarget(LOCAL, target), /PGOPTIONS/);
  } finally {
    if (previous === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = previous;
  }
});

// ---------- Entorno ----------

const NOT_LOCAL: Record<string, Record<string, string>> = {
  vacío: {},
  "solo base local": { DATABASE_URL: LOCAL },
  "sin base": { NODE_ENV: "development" },
  producción: { ...local, NODE_ENV: "production" },
  staging: { ...local, NODE_ENV: "staging" },
  "base remota": { ...local, DATABASE_URL: REMOTE },
  "base redirigida": { ...local, DATABASE_URL: `${LOCAL}?host=otro.example` },
  "Vercel": { ...local, VERCEL: "1" },
  "Vercel preview": { ...local, VERCEL_ENV: "preview" },
  "Vercel producción": { ...local, VERCEL_ENV: "production" },
  "Vercel desarrollo": { ...local, VERCEL_ENV: "development" },
};

test("local solo cuando se demuestra", () => {
  assert.equal(isLocalEnvironment(local), true);
  assert.equal(isLocalEnvironment({ ...local, NODE_ENV: "test" }), true);
  for (const [label, env] of Object.entries(NOT_LOCAL)) {
    assert.equal(isLocalEnvironment(env), false, label);
  }
});

test("la demo está apagada por defecto y no se activa fuera de local", () => {
  assert.equal(isDemoModeEnabled(local), false);
  for (const value of ["off", "true", "1", "ON", ""]) {
    assert.equal(isDemoModeEnabled({ ...local, DEMO_MODE: value }), false, value);
  }
  assert.equal(isDemoModeEnabled({ ...local, DEMO_MODE: "on" }), true);
  for (const [label, env] of Object.entries(NOT_LOCAL)) {
    assert.equal(isDemoModeEnabled({ ...env, DEMO_MODE: "on" }), false, label);
  }
});

test("fuera de local no hay almacenamiento de evidencias ni alternativa temporal", () => {
  assert.equal(isEvidenceStorageAvailable(local), true);
  for (const [label, env] of Object.entries(NOT_LOCAL)) {
    assert.equal(isEvidenceStorageAvailable(env), false, label);
    assert.throws(
      () => getEvidenceStorage({ ...env, EVIDENCE_LOCAL_DIR: "cualquiera" }),
      StorageNotConfiguredError,
      label,
    );
  }
});

// ---------- Cuentas demo ----------

test("se reconocen los dos dominios demo, con subdominios y punto final", () => {
  for (const email of [
    "a@propiedadconecta.test",
    "A@PropiedadConecta.TEST",
    "demo-admin@propertymatch.test",
    "a@PropertyMatch.test ",
    "a@sub.propertymatch.test",
    "a@propiedadconecta.test.",
    '"x@y"@propertymatch.test',
  ]) {
    assert.equal(isDemoEmail(email), true, email);
  }
  for (const email of [
    "a@propertymatch.com",
    "a@notpropertymatch.test",
    "a@propiedadconecta.test.example.com",
    "propertymatch.test",
    "propertymatch.test@gmail.com",
    "a@test.local",
  ]) {
    assert.equal(isDemoEmail(email), false, email);
  }
});

test("fuera de la demo se bloquean los no administradores de ambos dominios", () => {
  const prod = { NODE_ENV: "production", DATABASE_URL: REMOTE, DEMO_MODE: "on" };
  for (const domain of ["propiedadconecta.test", "propertymatch.test"]) {
    for (const role of ["AGENT", "BUYER"]) {
      const user = { email: `demo@${domain}`, role };
      assert.equal(isBlockedDemoAccount(user, prod), true);
      assert.equal(isBlockedDemoAccount(user, { ...local, DEMO_MODE: "on" }), false);
    }
    // Administrador demo: no se bloquea por código para no perder el acceso.
    assert.equal(isBlockedDemoAccount({ email: `demo@${domain}`, role: "ADMIN" }, prod), false);
  }
  assert.equal(isBlockedDemoAccount({ email: "a@real.com", role: "AGENT" }, prod), false);
});

// ---------- Protección de las pruebas ----------

test("se reconoce un proceso de pruebas", () => {
  assert.equal(isTestProcess({ NODE_TEST_CONTEXT: "child-v8" }, []), true);
  assert.equal(isTestProcess({}, ["--test"]), true);
  assert.equal(isTestProcess({}, ["/x/src/lib/algo.test.ts"]), true);
  assert.equal(isTestProcess({ NODE_ENV: "test" }, []), true);
  assert.equal(isTestProcess({ NODE_ENV: "development" }, ["next", "dev"]), false);
});

test("un proceso de pruebas solo admite una base local", () => {
  assert.doesNotThrow(() => assertSafeTestDatabase({ DATABASE_URL: LOCAL }, ["--test"]));
  for (const url of [undefined, REMOTE, `${LOCAL}?host=otro.example`]) {
    assert.throws(() => assertSafeTestDatabase({ DATABASE_URL: url }, ["--test"]), /local/);
  }
  // La aplicación no se ve afectada.
  assert.doesNotThrow(() =>
    assertSafeTestDatabase({ NODE_ENV: "production", DATABASE_URL: REMOTE }, ["next", "start"]),
  );
});

// Comprueba el cliente real: al cargarlo en un proceso de pruebas con una base
// remota (nombre inexistente) falla antes de crear nada.
test("el cliente de base de datos no se puede crear en pruebas contra una base remota", () => {
  const run = (url: string, testContext: boolean) => {
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: url };
    delete env.NODE_TEST_CONTEXT;
    if (testContext) env.NODE_TEST_CONTEXT = "child-v8";
    return spawnSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", 'await import("./src/lib/db.ts");'],
      { env, encoding: "utf8" },
    );
  };
  const blocked = run("postgres://u:p@base-remota.invalid/db", true);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /Las pruebas solo pueden usar una base de datos local/);
  assert.equal(run(LOCAL, true).status, 0);
});
