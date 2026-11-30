// Reglas del modo demo, sin dependencias de servidor ni de base de datos.
import { isLocalEnvironment } from "./environment";

// El dominio actual y el que usó el proyecto antes de cambiar de nombre: pueden
// quedar cuentas de cualquiera de los dos.
export const DEMO_EMAIL_DOMAINS = ["propiedadconecta.test", "propertymatch.test"] as const;

type Env = Record<string, string | undefined>;

// Condición necesaria para la demo, nunca suficiente: pedirla con
// DEMO_MODE="on" en un entorno que se declare local. La decisión final, que
// además exige demostrar la base de datos, está en devFeatures.ts.
export function isDemoRequested(env: Env = process.env): boolean {
  return env.DEMO_MODE === "on" && isLocalEnvironment(env);
}

// Incluye subdominios y el punto final, que identifican el mismo dominio.
export function isDemoEmail(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at < 0) return false;
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/\.+$/, "");
  return DEMO_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}
