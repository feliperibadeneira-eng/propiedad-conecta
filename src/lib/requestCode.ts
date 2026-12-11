// Código de una solicitud: los primeros 8 caracteres de su id, en mayúsculas
// (por ejemplo «A0C84289»). Sirve para pasarle una solicitud concreta a un agente,
// que la busca con ese código. No es un secreto ni da acceso a nada: el agente solo
// la ve si la solicitud sigue disponible, y sin los datos de contacto del comprador.
//
// Es distinto del «LEAD #…» de la compra de un agente (que sale del id de la compra).
export const REQUEST_CODE_LENGTH = 8;

export function requestCode(requestId: string): string {
  return requestId.slice(0, REQUEST_CODE_LENGTH).toUpperCase();
}

const FULL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHORT_CODE = /^[0-9a-f]{8}$/;

// Lo que alguien escribe o pega en un buscador → el código en minúsculas, listo para
// buscar por el comienzo del id; null si no tiene forma de código. Acepta «#», la
// palabra «Solicitud», espacios y mayúsculas o minúsculas, y también el id completo.
// Un «LEAD #…» no se acepta a propósito: es el código de otra cosa.
export function parseRequestCode(input: string | null | undefined): string | null {
  if (!input) return null;
  const cleaned = input
    .trim()
    .replace(/^solicitud\b/i, "")
    .replace(/[#\s]/g, "")
    .toLowerCase();
  if (SHORT_CODE.test(cleaned)) return cleaned;
  if (FULL_ID.test(cleaned)) return cleaned.slice(0, REQUEST_CODE_LENGTH);
  return null;
}
