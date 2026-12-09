// Lectura estricta de una URL de PostgreSQL. Solo se admite una URL que no
// pueda significar otra cosa que lo que muestra: sin parámetros que cambien el
// destino, la identidad o el esquema. Sin dependencias, para poder usarse en
// cualquier parte.

export class DatabaseTargetError extends Error {}

// Parámetros que ajustan la conexión pero no cambian a dónde ni como quién se
// conecta. Cualquier otro (host, port, user, dbname, options, schema...) se
// rechaza.
const ALLOWED_PARAMS = new Set([
  "sslmode",
  "channel_binding",
  "connect_timeout",
  "application_name",
  "pgbouncer",
  "connection_limit",
  "pool_timeout",
  "max_idle_connection_lifetime",
  "socket_timeout",
  "single_use_connections",
]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const ENCRYPTED_MODES = new Set(["require", "verify-ca", "verify-full"]);

export type DatabaseTarget = {
  host: string;
  port: number;
  database: string;
  user: string;
  sslmode: string | null;
};

export function parseDatabaseTarget(url: string | undefined): DatabaseTarget {
  // Los mensajes nunca incluyen la URL: contiene la contraseña.
  const fail = (reason: string): never => {
    throw new DatabaseTargetError(`DATABASE_URL no válida: ${reason}.`);
  };
  if (!url) return fail("no está definida");
  if (/\s/.test(url)) fail("contiene espacios o saltos de línea");

  let parsed: URL;
  let user: string;
  try {
    parsed = new URL(url);
    user = decodeURIComponent(parsed.username);
  } catch {
    return fail("no se puede interpretar");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    fail("el protocolo debe ser postgres:// o postgresql://");
  }
  if (parsed.hash) fail("no puede llevar #");
  const host = parsed.hostname;
  if (!/^([A-Za-z0-9._-]+|\[[0-9a-fA-F:]+\])$/.test(host)) {
    fail("falta un único nombre de host");
  }
  if (!user) fail("falta el usuario");
  const database = parsed.pathname.slice(1);
  if (!/^[A-Za-z0-9_.-]+$/.test(database)) fail("falta el nombre de la base de datos");

  const seen = new Set<string>();
  for (const key of parsed.searchParams.keys()) {
    if (!ALLOWED_PARAMS.has(key)) fail(`parámetro no permitido "${key}"`);
    if (seen.has(key)) fail(`parámetro repetido "${key}"`);
    seen.add(key);
  }

  return {
    host,
    port: parsed.port ? Number(parsed.port) : 5432,
    database,
    user,
    sslmode: parsed.searchParams.get("sslmode"),
  };
}

export function isLocalTarget(target: DatabaseTarget): boolean {
  return LOCAL_HOSTS.has(target.host);
}

export function isLocalDatabaseUrl(url: string | undefined): boolean {
  try {
    return isLocalTarget(parseDatabaseTarget(url));
  } catch {
    return false;
  }
}

// Lo que hay que teclear para confirmar el destino de una escritura.
export function describeTarget(target: DatabaseTarget): string {
  return `${target.user}@${target.host}:${target.port}/${target.database}`;
}

export function assertEncryptedIfRemote(target: DatabaseTarget): void {
  if (!isLocalTarget(target) && !ENCRYPTED_MODES.has(target.sslmode ?? "")) {
    throw new DatabaseTargetError(
      "Una base remota exige sslmode=require, verify-ca o verify-full.",
    );
  }
}
