// Reglas de los costos y precios que el administrador edita desde
// Configuración (costo de desbloquear un lead y paquetes de créditos).
// Todo es puro (sin base de datos) para poder probarlo directo.

export type WholeNumberLimits = { min: number; max: number };

// Topes de sentido común: no existen para limitar el negocio sino para que
// un cero de más al teclear («1000» en vez de «100») no se guarde en
// silencio y le cobre de más (o regale) créditos a todos los agentes.
export const PRICING_LIMITS = {
  unlockCost: { min: 1, max: 100 },
  packagePrice: { min: 1, max: 10_000 },
  packageCredits: { min: 1, max: 10_000 },
} as const satisfies Record<string, WholeNumberLimits>;

// Solo números enteros, sin signo, decimales ni separadores: «10», no
// «10.5», «-3», «1e3» ni «1,000». Devuelve null si no es válido.
export function parseWholeNumber(
  raw: unknown,
  limits: WholeNumberLimits,
): number | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  const value = Number(text);
  return value >= limits.min && value <= limits.max ? value : null;
}

// Para LEER lo guardado: si el valor guardado no sirve (alguien lo editó a
// mano en la base, por ejemplo), se usa el valor por defecto en vez de
// romper las compras o cobrar «NaN» créditos.
export function readWholeNumber(
  raw: string | undefined,
  limits: WholeNumberLimits,
  fallback: number,
): number {
  return parseWholeNumber(raw, limits) ?? fallback;
}
