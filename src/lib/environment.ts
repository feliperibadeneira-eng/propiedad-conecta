import { isLocalDatabaseUrl } from "./dbTarget";

type Env = Record<string, string | undefined>;

// "Local" se demuestra, no se supone: hace falta NODE_ENV de desarrollo o de
// pruebas, no estar en Vercel y usar una base de datos local. Cualquier duda
// cuenta como no local.
export function isLocalEnvironment(env: Env = process.env): boolean {
  if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") return false;
  if (env.VERCEL || env.VERCEL_ENV) return false;
  return isLocalDatabaseUrl(env.DATABASE_URL);
}
