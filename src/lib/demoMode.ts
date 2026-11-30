// Reglas del modo demo, sin dependencias de servidor ni de base de datos.

export const DEMO_EMAIL_DOMAIN = "@propiedadconecta.test";

type Env = Record<string, string | undefined>;

// Solo en desarrollo local. Ningún valor de configuración puede habilitarlo
// en producción ni en Vercel; DEMO_MODE=off permite apagarlo también en local.
export function isDemoModeEnabled(env: Env = process.env): boolean {
  if (env.NODE_ENV === "production") return false;
  if (env.VERCEL_ENV === "production" || env.VERCEL_ENV === "preview") return false;
  return env.DEMO_MODE !== "off";
}

export function isDemoEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(DEMO_EMAIL_DOMAIN);
}

// Una cuenta demo administradora NO se bloquea desde el código: si fuera el
// único administrador funcional, desplegar esto dejaría el sistema sin
// acceso. Se desactiva solo con prisma/secure-demo-accounts.ts, que exige
// otro administrador real con credenciales verificadas.
export function isBlockedDemoAccount(
  user: { email: string; role: string },
  env: Env = process.env,
): boolean {
  return !isDemoModeEnabled(env) && user.role !== "ADMIN" && isDemoEmail(user.email);
}
