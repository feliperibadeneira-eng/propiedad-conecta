// Con qué opciones se conecta la aplicación.
//
// Solo la aplicación compilada para producción y arrancada por la plataforma de
// despliegue se conecta sin comprobar. En todo lo demás (`next dev`,
// `next start`, pruebas y scripts) cada conexión debe demostrar que llega a una
// instancia local aislada (localInstance.ts): que DATABASE_URL diga
// "localhost" no basta, porque puede ser un túnel hacia otra base.
//
// Es una protección contra accidentes, no una barrera contra quien ejecute otro
// código: un servidor propio que cargue la aplicación ya compilada, sin la CLI
// de Next.js, no se distingue de la plataforma.
import type { PoolConfig } from "pg";
import { isLocalDatabaseUrl } from "./dbTarget";
import { localOnlyPoolConfig } from "./localInstance";

type Env = Record<string, string | undefined>;

// La define next.config.ts al compilar; fuera de ese código no existe.
declare const __COMPILED_BY_NEXT__: boolean | undefined;

export type Runtime = {
  args: readonly string[];
  // `process.env.NODE_ENV` escrito tal cual a propósito: Next.js lo sustituye al
  // compilar, así que cambiar la variable al ejecutar no lo cambia.
  buildMode: string | undefined;
  compiledByNext: boolean;
};

export function currentRuntime(): Runtime {
  return {
    args: [...process.execArgv, ...process.argv],
    buildMode: process.env.NODE_ENV,
    compiledByNext: typeof __COMPILED_BY_NEXT__ !== "undefined",
  };
}

export function isTestProcess(env: Env, args: readonly string[]): boolean {
  return (
    Boolean(env.NODE_TEST_CONTEXT) ||
    env.NODE_ENV === "test" ||
    args.some((a) => a === "--test" || /\.test\.[cm]?[jt]sx?$/.test(a))
  );
}

// `next start` (también por `npm run start` o `npx`). La plataforma de
// despliegue no arranca la aplicación con la CLI de Next.js.
export function startedByNextStart(args: readonly string[]): boolean {
  const cli = args.findIndex((a) => /(^|[\\/])next(\.js|\.cmd)?$/.test(a));
  return cli !== -1 && args.slice(cli + 1).includes("start");
}

// Las pruebas crean y borran datos: se niegan antes incluso de conectarse.
export function assertSafeTestDatabase(
  env: Env = process.env,
  args: readonly string[] = [...process.execArgv, ...process.argv],
): void {
  if (isTestProcess(env, args) && !isLocalDatabaseUrl(env.DATABASE_URL)) {
    throw new Error("Las pruebas solo pueden usar una base de datos local. Revisa DATABASE_URL.");
  }
}

export function databaseConnection(
  env: Env = process.env,
  runtime: Runtime = currentRuntime(),
): {
  config: PoolConfig;
  // Cada conexión demuestra que la base es local.
  verified: boolean;
  // No se ejecuta en modo producción.
  development: boolean;
} {
  const development = runtime.buildMode !== "production";
  const deployable = runtime.compiledByNext && !development;
  const verified =
    !deployable || startedByNextStart(runtime.args) || isTestProcess(env, runtime.args);
  if (!verified) {
    return { config: { connectionString: env.DATABASE_URL }, verified, development };
  }
  assertSafeTestDatabase(env, runtime.args);
  return { config: localOnlyPoolConfig(env.DATABASE_URL), verified, development };
}
