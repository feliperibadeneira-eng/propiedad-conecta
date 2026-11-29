// Fase 1 (auditoría aprobada) del motor de detección de datos de contacto
// en texto libre. Función pura, sin estado, sin dependencias — no se usa
// todavía en ningún lado (ver restricciones de esta fase). La política de
// qué hacer con cada resultado (bloquear, advertir, revisar) es una
// decisión de una fase posterior; acá solo se analiza y se sugiere.
//
// Ningún teléfono (PHONE_LOCAL / PHONE_INTERNATIONAL /
// SUSPICIOUS_NUMBER_SEQUENCE) produce suggestedAction "BLOCK" en esta
// etapa — ver classifyPhoneCandidate más abajo. Es una decisión de diseño,
// no un descuido: los patrones puramente numéricos colisionan con precios,
// fechas y códigos del dominio inmobiliario con más frecuencia que un
// email o una URL, que tienen sintaxis estructuralmente distintiva
// (revisión independiente, Fase 1.1, hallazgo H9).
//
// No implementa (deliberadamente, fuera de alcance de esta fase):
// - Traducción de números escritos en palabras ("nueve ocho...").
// - Detección semántica ("buscame en Instagram como...").
// - Direcciones de email escritas como "usuario arroba gmail punto com".
// - Menciones sueltas de usuario ("@juanperez") sin URL de perfil.
//
// Limitaciones de evasión conocidas y NO resueltas en esta fase (revisión
// independiente, Fase 1.1 — hallazgos H4 y H5, cada uno fijado con una
// prueba explícita más abajo que documenta el comportamiento actual):
// - Caracteres invisibles (espacio de ancho cero U+200B y similares)
//   insertados entre dígitos rompen la coincidencia de un número en varios
//   tramos más cortos, pudiendo evadir el umbral mínimo de 7 dígitos por
//   completo.
// - Dígitos de sistemas de numeración Unicode distintos de ASCII y de la
//   variante de ancho completo (ej. arábigo-índicos ٠-٩) no se normalizan
//   ni se reconocen — evaden la detección por completo.

export type ContactDetectionType =
  | "EMAIL"
  | "PHONE_LOCAL"
  | "PHONE_INTERNATIONAL"
  | "WHATSAPP_LINK"
  | "SOCIAL_LINK"
  | "GENERIC_URL"
  | "SUSPICIOUS_NUMBER_SEQUENCE";

export type ContactDetectionConfidence = "HIGH" | "MEDIUM" | "LOW";

// Resultado del análisis, no una acción — una fase posterior decide qué
// hacer con cada nivel (ver informe de la auditoría: BLOCK solo para
// patrones estructuralmente inequívocos, WARN para lo ambiguo, REVIEW para
// lo que conviene que un humano mire antes de actuar).
export type SuggestedAction = "BLOCK" | "WARN" | "REVIEW";

export type ContactDetectionMatch = {
  type: ContactDetectionType;
  // Substring exacto encontrado, tal como aparece en el texto analizado.
  match: string;
  // Posición dentro del texto ORIGINAL que se pasó a la función. La única
  // transformación que se aplica antes de buscar coincidencias es el
  // reemplazo 1 a 1 de dígitos de ancho completo por su dígito ASCII
  // (normalizeFullwidthDigits, más abajo), que nunca cambia la longitud
  // del texto — por eso index/match coinciden exactamente con el texto
  // original. Deliberadamente NO se usa text.normalize("NFKC") sobre todo
  // el string: esa normalización general sí puede cambiar la longitud en
  // otros puntos del mismo mensaje (ej. la ligadura "ﬁ" se expande a
  // "fi"), lo que desalinearía index respecto a lo que el usuario
  // realmente escribió (revisión independiente, Fase 1.1, hallazgo H6).
  index: number;
  confidence: ContactDetectionConfidence;
  suggestedAction: SuggestedAction;
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Dígitos de ancho completo Unicode (U+FF10-U+FF19, variante de
// compatibilidad usada por ejemplo en texto de teclados japoneses/chinos)
// → su dígito ASCII equivalente. Reemplazo carácter a carácter: nunca
// cambia la longitud del texto, así que index/match siguen apuntando a la
// posición correcta en el texto ORIGINAL (ver comentario del tipo arriba y
// hallazgo H6 de la revisión independiente). No cubre otros sistemas de
// numeración Unicode (ej. arábigo-índicos) — ver limitaciones conocidas al
// inicio del archivo (H5).
const FULLWIDTH_DIGIT_RE = /[０-９]/g;
function normalizeFullwidthDigits(text: string): string {
  return text.replace(FULLWIDTH_DIGIT_RE, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

// ---------- Patrones de alta confianza (estructura inequívoca) ----------

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const WHATSAPP_LINK_RE =
  /(?:https?:\/\/)?(?:api\.|chat\.)?(?:wa\.me|whatsapp\.com\/send)\/?[^\s]*/gi;

const SOCIAL_DOMAINS = [
  "instagram.com",
  "facebook.com",
  "fb.com",
  "fb.me",
  "twitter.com",
  "x.com",
  "tiktok.com",
  "t.me",
  "telegram.me",
  "telegram.org",
  "linkedin.com",
  "snapchat.com",
];
const SOCIAL_LINK_RE = new RegExp(
  `(?:https?:\\/\\/)?(?:www\\.)?(?:${SOCIAL_DOMAINS.map(escapeRegExp).join("|")})(?:\\/[^\\s]*)?`,
  "gi",
);

const PROTOCOL_URL_RE = /https?:\/\/[^\s]+/gi;

// TLDs plausibles para reconocer una URL SIN protocolo con confianza
// razonable — no es exhaustivo, es deliberadamente conservador: evita que
// "art.3" o "3.5" (un texto que por casualidad tiene un punto) se lean
// como dominio.
const KNOWN_TLDS = [
  "com",
  "net",
  "org",
  "io",
  "co",
  "info",
  "biz",
  "me",
  "ec",
  "app",
  "link",
  "shop",
  "store",
  "online",
];
const BARE_DOMAIN_RE = new RegExp(
  `\\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${KNOWN_TLDS.join("|")})\\b(?:\\/[^\\s]*)?`,
  "gi",
);

// "wa.me/593991234567." — el "[^\s]*" de los patrones de arriba es
// codicioso y se come la puntuación de cierre de oración si no hay un
// espacio de por medio. Se recorta DESPUÉS de hacer el match, nunca dentro
// de la propia regex (eso abriría la puerta a cortar casos legítimos de
// URL que sí terminan en esos caracteres antes de la puntuación real).
// Revisión independiente, Fase 1.1, hallazgo H10.
const TRAILING_PUNCTUATION_RE = /[.,;:!?]+$/;
function trimTrailingPunctuation(raw: string): string {
  return raw.replace(TRAILING_PUNCTUATION_RE, "");
}

// ---------- Secuencias numéricas (la parte ambigua) ----------

// Un teléfono real se escribe como dígitos separados por espacios, puntos,
// guiones (pegados al dígito) o entre paréntesis — nunca con un guion con
// espacio a los lados, que es casi siempre un rango ("100.000 - 150.000"),
// nunca cómo alguien tipea su número.
const RAW_DIGIT_RUN_RE = /[+]?\(?\d[\d\s().-]*\d\)?/g;

const RECOGNIZED_COUNTRY_CODES = ["593", "1", "34", "57", "51", "52", "54", "55", "56", "58"];

const UNIT_WORDS =
  /\b(m²|m2|metros|habitaci[oó]n(es)?|ba[ñn]o(s)?|parqueadero(s)?|cr[eé]dito(s)?|a[ñn]o(s)?|usd|d[oó]lares|%|piso(s)?)\b/i;

// "100.000", "1.500.000": separador de miles al estilo español — cada
// grupo después del primero tiene EXACTAMENTE 3 dígitos. Un teléfono nunca
// cae en esta forma exacta porque sus grupos no son todos de 3 (ej.
// "099.123.4567" termina en un grupo de 4).
function looksLikeThousandsGroupedNumber(candidate: string): boolean {
  if (!/^\d+(\.\d+)*$/.test(candidate)) return false;
  const parts = candidate.split(".");
  if (parts.length < 2) return false;
  const [first, ...rest] = parts;
  if (first.length < 1 || first.length > 3) return false;
  return rest.every((p) => p.length === 3);
}

// Cubre tanto un precio suelto ("100.000") como un rango ("100.000 -
// 150.000" o "100.000-150.000"): si cada lado de un guion es, por sí
// mismo, un número con separador de miles, el conjunto es un precio, no un
// teléfono.
function isPriceLike(candidate: string): boolean {
  const parts = candidate.split("-").map((p) => p.trim());
  return parts.length > 0 && parts.every((p) => p.length > 0 && looksLikeThousandsGroupedNumber(p));
}

// "15-12-2026" / "15.12.2026" (día-mes-año) y "2026-12-15" / "2026.12.15"
// (año-mes-día, formato ISO) — ninguna de las dos formas es cómo alguien
// tipea su teléfono. No cubre "/" porque ese separador ni siquiera entra en
// RAW_DIGIT_RUN_RE (a propósito: es el separador de fecha más común y lo
// distingue de entrada). La forma ISO se agregó en la Fase 1.1 (hallazgo
// H2 de la revisión independiente): antes solo se reconocía día-mes-año.
function looksLikeDateShape(candidate: string): boolean {
  if (/^\d{1,2}[.-]\d{1,2}[.-]\d{2,4}$/.test(candidate)) return true;
  if (/^\d{4}[.-]\d{1,2}[.-]\d{1,2}$/.test(candidate)) return true;
  return false;
}

function isPrecededByDollarSign(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 3), index);
  return /\$\s*$/.test(before);
}

// "USD 1850000", "USD 150000-200000": el símbolo "$" ya se cubre arriba,
// pero en el dominio inmobiliario el código de moneda también se escribe
// como palabra — debe excluir la secuencia igual que el símbolo (revisión
// independiente, Fase 1.1, hallazgo H3).
function isPrecededByCurrencyWord(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 6), index);
  return /\busd\s*$/i.test(before);
}

function isFollowedByUnitWord(text: string, endIndex: number): boolean {
  const after = text.slice(endIndex, endIndex + 20);
  return UNIT_WORDS.test(after);
}

// "PROP-2026-0145", "REF-12345678": un número pegado por guion a un
// prefijo alfabético es un código de referencia/propiedad — nadie
// antepone letras con guion sin espacio a su propio teléfono.
function isPrecededByAlphaDash(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 10), index);
  return /[a-zA-Z]-$/.test(before);
}

type PhoneClassification = Omit<ContactDetectionMatch, "match" | "index">;

function classifyPhoneCandidate(rawCandidate: string): PhoneClassification | null {
  const digitsOnly = rawCandidate.replace(/\D/g, "");
  const digitCount = digitsOnly.length;
  if (digitCount < 7 || digitCount > 15) return null;

  const hasPlus = rawCandidate.trim().startsWith("+");
  const chunks = rawCandidate.split(/[\s().-]+/).filter(Boolean);
  const maxChunkDigits = Math.max(...chunks.map((c) => c.replace(/\D/g, "").length));
  // Los teléfonos reales se agrupan en bloques de 2 a 4 dígitos (099-123-
  // 4567, 02 345 6789); un bloque de 5+ ya no es una agrupación típica de
  // teléfono — se reporta con confianza baja en vez de descartarse del
  // todo, para no esconder un caso real poco común.
  const hasOddGrouping = chunks.length > 1 && maxChunkDigits > 4;

  if (hasPlus || /^00\d/.test(digitsOnly)) {
    const withoutPrefix = hasPlus ? digitsOnly : digitsOnly.slice(2);
    const recognized = RECOGNIZED_COUNTRY_CODES.some((c) => withoutPrefix.startsWith(c));
    return {
      type: "PHONE_INTERNATIONAL",
      confidence: hasOddGrouping ? "LOW" : recognized ? "HIGH" : "MEDIUM",
      suggestedAction: hasOddGrouping ? "REVIEW" : "WARN",
    };
  }

  if (hasOddGrouping) {
    return { type: "SUSPICIOUS_NUMBER_SEQUENCE", confidence: "LOW", suggestedAction: "REVIEW" };
  }

  // Celular ecuatoriano con el 0 de marcado nacional: 09 + 8 dígitos = 10.
  if (/^09\d{8}$/.test(digitsOnly)) {
    return { type: "PHONE_LOCAL", confidence: "HIGH", suggestedAction: "WARN" };
  }
  // Mismo número sin el 0 inicial (9 + 8 dígitos = 9).
  if (/^9\d{8}$/.test(digitsOnly)) {
    return { type: "PHONE_LOCAL", confidence: "MEDIUM", suggestedAction: "WARN" };
  }
  if (digitCount === 7 || digitCount === 8) {
    return { type: "PHONE_LOCAL", confidence: "MEDIUM", suggestedAction: "WARN" };
  }
  if (digitCount === 9 || digitCount === 10) {
    return { type: "PHONE_LOCAL", confidence: "MEDIUM", suggestedAction: "WARN" };
  }
  // 11-15 dígitos sin "+" ni "00": probablemente internacional tipeado sin
  // prefijo — la forma más débil de la señal, de ahí LOW/REVIEW.
  return { type: "PHONE_INTERNATIONAL", confidence: "LOW", suggestedAction: "REVIEW" };
}

type ClaimedRange = { start: number; end: number; type: ContactDetectionType };

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

// Separa un candidato crudo en sub-candidatos cuando contiene un guion con
// espacio a algún lado (" - " o "- "/" -") — la forma en que alguien
// escribe un rango, nunca un teléfono real. Devuelve también la posición
// de cada pedazo dentro del texto original para no perder `index`.
function splitOnSpacedDashes(raw: string, baseIndex: number): Array<{ text: string; index: number }> {
  const parts = raw.split(/\s+-\s*|\s*-\s+/);
  if (parts.length === 1) return [{ text: raw, index: baseIndex }];
  const results: Array<{ text: string; index: number }> = [];
  let cursor = 0;
  for (const part of parts) {
    const localIndex = raw.indexOf(part, cursor);
    const trimmed = part.trim();
    if (trimmed) {
      const leadingWhitespace = part.length - part.trimStart().length;
      results.push({ text: trimmed, index: baseIndex + localIndex + leadingWhitespace });
    }
    cursor = localIndex + part.length;
  }
  return results;
}

export function detectPossibleContactInfo(text: string): ContactDetectionMatch[] {
  const normalized = normalizeFullwidthDigits(text);
  const results: ContactDetectionMatch[] = [];
  const claimed: ClaimedRange[] = [];

  function claim(start: number, end: number, type: ContactDetectionType) {
    claimed.push({ start, end, type });
  }

  // Bloquea contra CUALQUIER rango ya reclamado — el comportamiento
  // original, usado por todas las categorías salvo la detección de
  // teléfono (ver overlapsNonUrlClaim debajo). Deliberado: para que, por
  // ejemplo, una URL de WhatsApp no se vuelva a contar como "URL
  // genérica".
  function overlapsAny(start: number, end: number): boolean {
    return claimed.some((c) => rangesOverlap(start, end, c.start, c.end));
  }

  // Usado solo por la detección de teléfono: un rango ya reclamado como
  // GENERIC_URL no bloquea, porque un teléfono puede venir pegado en la
  // ruta de una URL ("miagencia.com/0991234567") y ambas señales son
  // relevantes por separado — revisión independiente, Fase 1.1, hallazgo
  // H1. EMAIL, WHATSAPP_LINK y SOCIAL_LINK sí siguen bloqueando: sus
  // dígitos SON el propio dato de contacto (el número dentro de un link de
  // wa.me, por ejemplo) — reportarlos aparte duplicaría la misma señal en
  // vez de aportar una nueva.
  function overlapsNonUrlClaim(start: number, end: number): boolean {
    return claimed.some((c) => c.type !== "GENERIC_URL" && rangesOverlap(start, end, c.start, c.end));
  }

  // Orden deliberado: los patrones más inequívocos primero, para que
  // "claimed" les gane el espacio a los menos específicos (ej. que una
  // URL de WhatsApp no se vuelva a contar como "URL genérica").
  for (const re of [EMAIL_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(normalized))) {
      const start = m.index;
      const end = start + m[0].length;
      if (overlapsAny(start, end)) continue;
      results.push({ type: "EMAIL", match: m[0], index: start, confidence: "HIGH", suggestedAction: "BLOCK" });
      claim(start, end, "EMAIL");
    }
  }

  WHATSAPP_LINK_RE.lastIndex = 0;
  {
    let m: RegExpExecArray | null;
    while ((m = WHATSAPP_LINK_RE.exec(normalized))) {
      const start = m.index;
      const match = trimTrailingPunctuation(m[0]);
      const end = start + match.length;
      if (!match || overlapsAny(start, end)) continue;
      results.push({ type: "WHATSAPP_LINK", match, index: start, confidence: "HIGH", suggestedAction: "BLOCK" });
      claim(start, end, "WHATSAPP_LINK");
    }
  }

  SOCIAL_LINK_RE.lastIndex = 0;
  {
    let m: RegExpExecArray | null;
    while ((m = SOCIAL_LINK_RE.exec(normalized))) {
      const start = m.index;
      const match = trimTrailingPunctuation(m[0]);
      const end = start + match.length;
      if (!match || overlapsAny(start, end)) continue;
      results.push({ type: "SOCIAL_LINK", match, index: start, confidence: "HIGH", suggestedAction: "BLOCK" });
      claim(start, end, "SOCIAL_LINK");
    }
  }

  PROTOCOL_URL_RE.lastIndex = 0;
  {
    let m: RegExpExecArray | null;
    while ((m = PROTOCOL_URL_RE.exec(normalized))) {
      const start = m.index;
      const match = trimTrailingPunctuation(m[0]);
      const end = start + match.length;
      if (!match || overlapsAny(start, end)) continue;
      results.push({ type: "GENERIC_URL", match, index: start, confidence: "HIGH", suggestedAction: "BLOCK" });
      claim(start, end, "GENERIC_URL");
    }
  }

  BARE_DOMAIN_RE.lastIndex = 0;
  {
    let m: RegExpExecArray | null;
    while ((m = BARE_DOMAIN_RE.exec(normalized))) {
      const start = m.index;
      const match = trimTrailingPunctuation(m[0]);
      const end = start + match.length;
      if (!match || overlapsAny(start, end)) continue;
      results.push({ type: "GENERIC_URL", match, index: start, confidence: "MEDIUM", suggestedAction: "WARN" });
      claim(start, end, "GENERIC_URL");
    }
  }

  RAW_DIGIT_RUN_RE.lastIndex = 0;
  {
    let m: RegExpExecArray | null;
    while ((m = RAW_DIGIT_RUN_RE.exec(normalized))) {
      const raw = m[0];
      const rawStart = m.index;
      if (overlapsNonUrlClaim(rawStart, rawStart + raw.length)) continue;

      for (const { text: candidate, index: candidateIndex } of splitOnSpacedDashes(raw, rawStart)) {
        if (isPriceLike(candidate)) continue;
        if (looksLikeDateShape(candidate)) continue;
        if (isPrecededByDollarSign(normalized, candidateIndex)) continue;
        if (isPrecededByCurrencyWord(normalized, candidateIndex)) continue;
        if (isFollowedByUnitWord(normalized, candidateIndex + candidate.length)) continue;
        if (isPrecededByAlphaDash(normalized, candidateIndex)) continue;

        const classified = classifyPhoneCandidate(candidate);
        if (!classified) continue;

        const end = candidateIndex + candidate.length;
        if (overlapsNonUrlClaim(candidateIndex, end)) continue;
        results.push({ ...classified, match: candidate, index: candidateIndex });
        claim(candidateIndex, end, classified.type);
      }
    }
  }

  return results.sort((a, b) => a.index - b.index);
}
