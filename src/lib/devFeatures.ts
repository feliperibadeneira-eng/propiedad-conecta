// Las funciones que solo existen en desarrollo. Las variables de entorno y la
// URL solo pueden apagarlas: para encenderlas la propia conexión de la
// aplicación tiene que haber demostrado que llega a una instancia local aislada.
import { isProvenLocalDatabase } from "./db";
import { isDemoEmail, isDemoRequested } from "./demoMode";
import { isLocalEnvironment } from "./environment";

type Env = Record<string, string | undefined>;
type Proof = () => Promise<boolean>;

export async function isDemoModeEnabled(
  env: Env = process.env,
  prove: Proof = isProvenLocalDatabase,
): Promise<boolean> {
  return isDemoRequested(env) && (await prove());
}

// Una cuenta demo administradora NO se bloquea desde el código: si fuera el
// único administrador funcional, desplegar esto dejaría el sistema sin
// acceso. Se desactiva solo con prisma/secure-demo-accounts.ts, que exige
// otro administrador real con credenciales verificadas.
export async function isBlockedDemoAccount(
  user: { email: string; role: string },
  env: Env = process.env,
  prove: Proof = isProvenLocalDatabase,
): Promise<boolean> {
  if (user.role === "ADMIN" || !isDemoEmail(user.email)) return false;
  return !(await isDemoModeEnabled(env, prove));
}

// El almacenamiento local de evidencias escribe archivos en este equipo y filas
// en la base: solo con la misma demostración.
export async function isLocalStorageAllowed(
  env: Env = process.env,
  prove: Proof = isProvenLocalDatabase,
): Promise<boolean> {
  return isLocalEnvironment(env) && (await prove());
}
