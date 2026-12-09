// El único camino admitido para que el repositorio migre la base de producción:
// el build de producción en Vercel, con migraciones autorizadas de antemano.
// Hacen falta las dos cosas:
//   1. La identidad del build, firmada por Vercel (vercelIdentity.ts).
//   2. Una autorización firmada con una clave que solo tiene quien autoriza.
//
// La autorización es un archivo versionado que nombra el destino (como huella,
// sin publicar el host), el proyecto de Vercel, cada migración con la huella de
// su SQL y una caducidad. Cualquier cambio invalida la firma. La clave pública
// con la que se verifica se configura en Vercel, fuera del repositorio.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "crypto";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { Client } from "pg";
import { PrismaGuardError } from "./prismaPolicy";
import { verifyVercelToken, type TokenCheck } from "./vercelIdentity";

export const AUTHORIZATION_FILE = join("prisma", "deploy-authorization.json");
export const MIGRATIONS_DIR = join("prisma", "migrations");
export const PUBLIC_KEY_VARIABLE = "DEPLOY_AUTH_PUBLIC_KEY";
export const VALIDITY_HOURS = 72;
// Margen entre el reloj de quien autoriza y el del build.
const CLOCK_SKEW_MS = 5 * 60 * 1000;

type Env = Record<string, string | undefined>;

const sha256 = (data: string | Buffer) =>
  `sha256:${createHash("sha256").update(data).digest("hex")}`;

// Parámetros que forman parte del destino, y los que lo cambiarían por detrás.
const PART_OF_DESTINATION = ["options", "schema"];
const REDIRECTING = ["host", "hostaddr", "port", "dbname", "database", "user", "password", "service"];

// `host:puerto/base`, más `options` y `schema` si los hay. Sin credenciales.
export function canonicalDestination(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PrismaGuardError("La URL de la base no se puede interpretar.");
  }
  const redirect = REDIRECTING.find((name) => parsed.searchParams.has(name));
  if (redirect) {
    throw new PrismaGuardError(`La URL de la base no puede llevar el parámetro "${redirect}".`);
  }
  const database = parsed.pathname.slice(1);
  if (!parsed.hostname || !/^[A-Za-z0-9_.-]+$/.test(database)) {
    throw new PrismaGuardError("Falta el host o el nombre de la base.");
  }
  const extra = PART_OF_DESTINATION.flatMap((name) =>
    parsed.searchParams.getAll(name).map((value) => `${name}=${value}`),
  );
  return `${parsed.hostname.toLowerCase()}:${parsed.port || "5432"}/${database}${
    extra.length ? `?${extra.join("&")}` : ""
  }`;
}

export const destinationFingerprint = (destination: string) => sha256(destination);

export function migrationChecksums(directory = MIGRATIONS_DIR): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of readdirSync(directory).sort()) {
    const file = join(directory, name, "migration.sql");
    if (existsSync(file)) result[name] = sha256(readFileSync(file));
  }
  return result;
}

export type Authorization = {
  version: 2;
  target: string;
  projectId: string;
  migrations: Record<string, string>;
  issuedAt: string;
  expiresAt: string;
  signature: string;
};

// Lo que se firma, en un orden fijo.
export const signedContent = (a: Omit<Authorization, "signature">) =>
  Buffer.from(
    JSON.stringify([
      a.version,
      a.target,
      a.projectId,
      Object.keys(a.migrations)
        .sort()
        .map((name) => [name, a.migrations[name]]),
      a.issuedAt,
      a.expiresAt,
    ]),
  );

// Par de claves Ed25519: la privada, cifrada con una contraseña.
export function generateDeployKey(passphrase: string): { privatePem: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privatePem: privateKey
      .export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase })
      .toString(),
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

export function signAuthorization(input: {
  destination: string;
  projectId: string;
  migrations: Record<string, string>;
  privatePem: string;
  passphrase: string;
  now?: number;
}): Authorization {
  let key;
  try {
    key = createPrivateKey({ key: input.privatePem, passphrase: input.passphrase });
  } catch {
    throw new PrismaGuardError("No se pudo abrir la clave: revisa la contraseña.");
  }
  const now = input.now ?? Date.now();
  const content = {
    version: 2 as const,
    target: destinationFingerprint(input.destination),
    projectId: input.projectId,
    migrations: input.migrations,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + VALIDITY_HOURS * 60 * 60 * 1000).toISOString(),
  };
  return { ...content, signature: sign(null, signedContent(content), key).toString("base64") };
}

export function readAuthorization(file = AUTHORIZATION_FILE): Authorization | null {
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as Authorization;
    const text = [data.target, data.projectId, data.issuedAt, data.expiresAt, data.signature];
    if (
      data.version === 2 &&
      text.every((value) => typeof value === "string") &&
      data.migrations &&
      typeof data.migrations === "object"
    ) {
      return data;
    }
  } catch {
    // Se informa abajo.
  }
  throw new PrismaGuardError(`${file} no tiene el formato esperado.`);
}

function hasValidSignature(authorization: Authorization, publicKey: string): boolean {
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, "base64"),
      format: "der",
      type: "spki",
    });
    if (key.asymmetricKeyType !== "ed25519") return false;
    const signature = Buffer.from(authorization.signature, "base64");
    return verify(null, signedContent(authorization), key, signature);
  } catch {
    return false;
  }
}

// Lanza salvo que la autorización sea auténtica, esté vigente y corresponda a
// este proyecto, a este destino y exactamente a las migraciones pendientes.
export function assertAuthorized(input: {
  authorization: Authorization | null;
  publicKey: string | undefined;
  destination: string;
  projectId: string;
  pending: string[];
  checksums: Record<string, string>;
  now?: number;
}): void {
  const { authorization, publicKey, pending, checksums } = input;
  const how = "Autorízalas con `npm run deploy:authorize` (ver DEPLOY.md).";
  const refuse = (reason: string): never => {
    throw new PrismaGuardError(`${reason} ${how}`);
  };
  if (!authorization) {
    return refuse(`Hay migraciones pendientes sin autorización: ${pending.join(", ")}.`);
  }
  if (!publicKey) {
    refuse(`Falta ${PUBLIC_KEY_VARIABLE} en las variables de producción.`);
  }
  if (!hasValidSignature(authorization, publicKey!)) {
    refuse("La firma de la autorización no es válida (¿se modificó, o es de otra clave?).");
  }
  const now = input.now ?? Date.now();
  const issued = Date.parse(authorization.issuedAt);
  const expires = Date.parse(authorization.expiresAt);
  if (
    !(issued <= now + CLOCK_SKEW_MS) ||
    !(now <= expires) ||
    !(expires - issued <= VALIDITY_HOURS * 60 * 60 * 1000)
  ) {
    refuse("La autorización caducó o sus fechas no son válidas.");
  }
  if (authorization.projectId !== input.projectId) {
    refuse("La autorización es para otro proyecto de Vercel.");
  }
  if (authorization.target !== destinationFingerprint(input.destination)) {
    refuse("La autorización es para otra base de datos.");
  }
  const authorized = Object.keys(authorization.migrations).sort();
  if (authorized.join() !== [...pending].sort().join()) {
    refuse(
      `La autorización no coincide con lo pendiente. Pendientes: ${pending.join(", ")}. Autorizadas: ${authorized.join(", ")}.`,
    );
  }
  const changed = pending.filter((name) => authorization.migrations[name] !== checksums[name]);
  if (changed.length) {
    refuse(`Migraciones modificadas después de autorizarlas: ${changed.join(", ")}.`);
  }
}

// ---------- Dónde se está ejecutando ----------

export type BuildHost = { platform: string; osRelease: string | null };

// Se lee del sistema, no del entorno.
export function readBuildHost(): BuildHost {
  const file = "/etc/os-release";
  return {
    platform: process.platform,
    osRelease: existsSync(/* turbopackIgnore: true */ file)
      ? readFileSync(/* turbopackIgnore: true */ file, "utf8")
      : null,
  };
}

// La imagen de build de Vercel es Amazon Linux
// (https://vercel.com/docs/builds/build-image). Por sí solo no prueba nada
// (cualquiera puede usar esa distribución): solo descarta pronto, y sin
// conectarse, lo que claramente no es el build.
export function isVercelBuildImage(host: BuildHost): boolean {
  return host.platform === "linux" && /^ID="?amzn"?\s*$/m.test(host.osRelease ?? "");
}

export type BuildPlan = "skip" | "migrate-production";

// Qué hace el paso de migraciones de `npm run build`.
export function decideBuildMigrations(env: Env, host: BuildHost): { plan: BuildPlan; reason: string } {
  if (env.VERCEL_ENV === "production") {
    if (!isVercelBuildImage(host) || env.VERCEL !== "1") {
      throw new PrismaGuardError(
        "VERCEL_ENV=production fuera del build de Vercel: no se aplica ninguna migración.",
      );
    }
    if (!env.DATABASE_URL) {
      throw new PrismaGuardError("Build de producción sin DATABASE_URL.");
    }
    return { plan: "migrate-production", reason: "build de producción en Vercel" };
  }
  if (!env.VERCEL_ENV && env.VERCEL === "1" && isVercelBuildImage(host)) {
    throw new PrismaGuardError(
      "Build en Vercel sin VERCEL_ENV: activa las variables de sistema del proyecto.",
    );
  }
  return {
    plan: "skip",
    reason: env.VERCEL_ENV
      ? `VERCEL_ENV=${env.VERCEL_ENV}`
      : "no es un build de producción en Vercel",
  };
}

// Migraciones del repositorio que la base aún no tiene aplicadas. Solo lee.
export async function pendingMigrations(
  url: string,
  checksums: Record<string, string> = migrationChecksums(),
): Promise<string[]> {
  const schema = new URL(url).searchParams.get("schema") ?? "public";
  if (!/^[A-Za-z0-9_]+$/.test(schema)) throw new PrismaGuardError("Esquema no válido en la URL.");
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    const table = `"${schema}"."_prisma_migrations"`;
    const exists = await client.query("SELECT to_regclass($1) IS NOT NULL AS found", [table]);
    const applied = exists.rows[0].found
      ? await client.query(
          `SELECT migration_name FROM ${table}
           WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
        )
      : { rows: [] };
    await client.query("ROLLBACK");
    const done = new Set(applied.rows.map((r) => r.migration_name as string));
    return Object.keys(checksums).filter((name) => !done.has(name));
  } finally {
    await client.end();
  }
}

// La comprobación completa antes de que `migrate deploy` toque producción. El
// contexto y la identidad se verifican antes de conectarse a la base.
export async function assertProductionMigrationAllowed(
  env: Env,
  host: BuildHost,
  check: TokenCheck & { authorizationFile?: string } = {},
): Promise<string[]> {
  if (decideBuildMigrations(env, host).plan !== "migrate-production") {
    throw new PrismaGuardError(
      "Las bases remotas solo se migran desde el build de producción en Vercel.",
    );
  }
  const identity = await verifyVercelToken(env.VERCEL_OIDC_TOKEN, check);
  if (identity.environment !== "production") {
    throw new PrismaGuardError(
      `El token de Vercel es del entorno "${identity.environment}", no de producción.`,
    );
  }
  const url = env.DATABASE_URL!;
  const destination = canonicalDestination(url);
  const checksums = migrationChecksums();
  const pending = await pendingMigrations(url, checksums);
  if (pending.length) {
    assertAuthorized({
      authorization: readAuthorization(check.authorizationFile),
      publicKey: env[PUBLIC_KEY_VARIABLE],
      destination,
      projectId: identity.projectId,
      pending,
      checksums,
      now: check.now,
    });
  }
  return pending;
}
