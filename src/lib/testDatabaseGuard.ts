// Las pruebas crean y borran datos: nunca deben tocar una base que no sea una
// instancia local aislada, aunque DATABASE_URL (o .env) apunte a otra o a un
// túnel en localhost.
import type { PoolConfig } from "pg";
import { isLocalDatabaseUrl } from "./dbTarget";
import { localOnlyPoolConfig } from "./localInstance";

type Env = Record<string, string | undefined>;

export function isTestProcess(env: Env, args: readonly string[]): boolean {
  return (
    Boolean(env.NODE_TEST_CONTEXT) ||
    env.NODE_ENV === "test" ||
    args.some((a) => a === "--test" || /\.test\.[cm]?[jt]sx?$/.test(a))
  );
}

export function assertSafeTestDatabase(
  env: Env = process.env,
  args: readonly string[] = [...process.execArgv, ...process.argv],
): void {
  if (isTestProcess(env, args) && !isLocalDatabaseUrl(env.DATABASE_URL)) {
    throw new Error("Las pruebas solo pueden usar una base de datos local. Revisa DATABASE_URL.");
  }
}

// Opciones de conexión del cliente de la aplicación. En un proceso de pruebas,
// además de exigir una URL local, cada conexión demuestra que el servidor está
// en este equipo antes de ejecutar nada.
export function databaseConnection(
  env: Env = process.env,
  args: readonly string[] = [...process.execArgv, ...process.argv],
): PoolConfig {
  if (!isTestProcess(env, args)) return { connectionString: env.DATABASE_URL };
  assertSafeTestDatabase(env, args);
  return localOnlyPoolConfig(env.DATABASE_URL);
}
