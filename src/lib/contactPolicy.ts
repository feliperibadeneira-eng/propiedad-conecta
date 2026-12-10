// Qué datos de contacto NO se pueden escribir en un texto que ve otra persona
// (el chat y los textos de una propiedad). Función pura, sin base de datos.
//
// Se apoya en el detector (contactDetection.ts), que solo analiza. Aquí se decide:
//  - correos, enlaces de WhatsApp, redes sociales y cualquier enlace: se bloquean
//    (el detector ya los marca como BLOCK);
//  - teléfonos (celulares, fijos, con o sin prefijo de país): se bloquean, salvo que
//    el número sea claramente un precio (ver `looksLikeMoney`).
//
// Lo que NO hace esta versión: reconocer números escritos con caracteres invisibles,
// dígitos de otros alfabetos, palabras ("cero nueve…") ni correos disfrazados. Eso
// queda para una segunda entrega y sigue documentado en contactDetection.ts.
import {
  detectPossibleContactInfo,
  type ContactDetectionMatch,
  type ContactDetectionType,
} from "@/lib/contactDetection";

export type BlockedContactKind = "EMAIL" | "WHATSAPP_LINK" | "SOCIAL_LINK" | "LINK" | "PHONE";

export type BlockedContact = { kind: BlockedContactKind; match: string };

// Cómo se nombra lo bloqueado en un mensaje al usuario.
export const BLOCKED_CONTACT_LABELS: Record<BlockedContactKind, string> = {
  EMAIL: "un email",
  WHATSAPP_LINK: "un link de WhatsApp",
  SOCIAL_LINK: "un link de red social",
  LINK: "un link",
  PHONE: "un teléfono",
};

const PHONE_TYPES = new Set<ContactDetectionType>([
  "PHONE_LOCAL",
  "PHONE_INTERNATIONAL",
  "SUSPICIOUS_NUMBER_SEQUENCE",
]);

// ---------- Presupuestos de 7 u 8 dígitos pegados ----------
//
// «Presupuesto máximo 1850000» tiene la forma de un teléfono fijo sin código de
// área. Se trata como dinero solo si se cumplen TODAS estas condiciones:
//  - son 7 u 8 dígitos seguidos, sin separadores y sin 0 inicial (los celulares
//    llevan 0 o tienen 9-10 dígitos, y esos nunca se tratan como precio);
//  - antes, en la misma oración y a pocas letras, hay una palabra de dinero
//    («presupuesto», «hasta», «precio»…), o justo después dice «negociable»;
//  - entre esa palabra y el número no hay una palabra de contacto («llámame»,
//    «WhatsApp», «teléfono»…).
const MONEY_WORDS =
  /\b(presupuesto|hasta|m[aá]xim[oa]|m[ií]nim[oa]|precio|valor|cuestan?|vale|desde|costo|tope|aprox(?:imadamente)?|unos|entre|entrada|cr[eé]dito|biess)\b/i;
const CONTACT_WORDS =
  /(ll[aá]ma|escrib|contact|whats|wasap|cel\b|celular|tel\b|tel[eé]fono|fono|m[oó]vil|n[uú]mero|marca|comun[ií]ca|habla)/i;
const MONEY_LOOKBACK = 40;

function looksLikeMoney(text: string, match: ContactDetectionMatch): boolean {
  if (!/^[1-9]\d{6,7}$/.test(match.match)) return false;

  const before = text.slice(0, match.index);
  const sentenceStart = Math.max(
    before.lastIndexOf("."),
    before.lastIndexOf("!"),
    before.lastIndexOf("?"),
    before.lastIndexOf("\n"),
  );
  const window = before.slice(Math.max(sentenceStart + 1, before.length - MONEY_LOOKBACK));
  if (CONTACT_WORDS.test(window)) return false;
  if (MONEY_WORDS.test(window)) return true;

  const after = text.slice(match.index + match.match.length, match.index + match.match.length + 20);
  return /^\s*negociable\b/i.test(after);
}

function kindOf(type: ContactDetectionType): BlockedContactKind {
  switch (type) {
    case "EMAIL":
      return "EMAIL";
    case "WHATSAPP_LINK":
      return "WHATSAPP_LINK";
    case "SOCIAL_LINK":
      return "SOCIAL_LINK";
    case "GENERIC_URL":
      return "LINK";
    default:
      return "PHONE";
  }
}

// El primer dato de contacto que no se puede escribir en `text`, o null.
export function findBlockedContact(text: string): BlockedContact | null {
  for (const match of detectPossibleContactInfo(text)) {
    if (match.suggestedAction === "BLOCK") return { kind: kindOf(match.type), match: match.match };
    if (PHONE_TYPES.has(match.type) && !looksLikeMoney(text, match)) {
      return { kind: "PHONE", match: match.match };
    }
  }
  return null;
}
