// Nombres de personas: nombres y apellidos por separado, y la versión protegida
// que ve el agente mientras no tiene el contacto del comprador.
//
// Es puro (sin base de datos): lo usan el registro, el servidor al enmascarar y
// las pruebas.
//
// `User.name` sigue siendo el nombre completo («Luis Morales»): es lo que leen
// todas las pantallas. `firstNames` / `lastNames` guardan el mismo nombre por
// separado para poder ocultar solo el apellido. Las cuentas anteriores a esta
// separación no los tienen (quedan en null) y se protegen con una regla simple.

export const MASK_SUFFIX = "...";

// Espacios al borde y repetidos fuera: «  Ana   María » → «Ana María».
export function cleanNamePart(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

export function joinFullName(firstNames: string, lastNames: string): string {
  return `${cleanNamePart(firstNames)} ${cleanNamePart(lastNames)}`.trim();
}

function initialOf(text: string): string {
  const first = Array.from(text.trim())[0] ?? "";
  return first.toLocaleUpperCase("es");
}

// Para mostrar los dos campos de una cuenta anterior (solo tiene el nombre
// completo): una primera propuesta que la persona revisa. Con tres palabras
// asume un nombre; con cuatro o más, mitad y mitad.
export function splitLegacyName(fullName: string): { firstNames: string; lastNames: string } {
  const words = cleanNamePart(fullName).split(" ").filter(Boolean);
  if (words.length <= 1) return { firstNames: words.join(" "), lastNames: "" };
  const given = words.length >= 4 ? Math.ceil(words.length / 2) : 1;
  return { firstNames: words.slice(0, given).join(" "), lastNames: words.slice(given).join(" ") };
}

// El nombre que ve el agente antes de tener el contacto: todos los nombres y la
// inicial del primer apellido, con puntos suspensivos («Luis M...»).
//
// - Con la cuenta separada (nombres y apellidos): «María Fernanda O...».
// - Una cuenta anterior, o una solicitud cuyo nombre no coincide con el de la
//   cuenta: primera palabra e inicial de la última («María V...»).
// - Un nombre de una sola palabra se deja tal cual: no hay apellido que ocultar.
//
// Los datos separados solo se usan si, unidos, dan exactamente el nombre que se
// va a mostrar; así un nombre distinto nunca se enmascara con un apellido ajeno.
export function maskedPersonName(params: {
  fullName: string;
  firstNames?: string | null;
  lastNames?: string | null;
}): string {
  const full = cleanNamePart(params.fullName);
  const first = params.firstNames ? cleanNamePart(params.firstNames) : "";
  const last = params.lastNames ? cleanNamePart(params.lastNames) : "";
  if (first && last && joinFullName(first, last).toLocaleLowerCase("es") === full.toLocaleLowerCase("es")) {
    return `${first} ${initialOf(last)}${MASK_SUFFIX}`;
  }
  const words = full.split(" ").filter(Boolean);
  if (words.length <= 1) return full;
  return `${words[0]} ${initialOf(words[words.length - 1])}${MASK_SUFFIX}`;
}
