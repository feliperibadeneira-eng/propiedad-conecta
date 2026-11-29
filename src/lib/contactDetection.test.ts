// Pruebas de detectPossibleContactInfo() — función pura, sin DB, sin
// dependencias del resto del proyecto. Cubre casos positivos (sección 1 de
// la auditoría aprobada), reglas de formato (sección 2) y, sobre todo,
// falsos positivos del dominio inmobiliario (sección 3): un precio, un
// rango, una dirección, un piso/torre, m²/habitaciones, una fecha o un
// código de lead NUNCA deben clasificarse como teléfono.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectPossibleContactInfo, type ContactDetectionMatch } from "./contactDetection";

function types(matches: ContactDetectionMatch[]): string[] {
  return matches.map((m) => m.type);
}

// ---------- Emails ----------

test("detecta un email convencional", () => {
  const r = detectPossibleContactInfo("Escribime a juan.perez@gmail.com por favor");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.type, "EMAIL");
  assert.equal(r[0]!.match, "juan.perez@gmail.com");
  assert.equal(r[0]!.confidence, "HIGH");
  assert.equal(r[0]!.suggestedAction, "BLOCK");
});

test("detecta un email con + y subdominio", () => {
  const r = detectPossibleContactInfo("mi correo: juan+ventas@mail.empresa.com.ec");
  assert.deepEqual(types(r), ["EMAIL"]);
  assert.equal(r[0]!.match, "juan+ventas@mail.empresa.com.ec");
});

test("no detecta nada en texto sin arroba ni dominio", () => {
  const r = detectPossibleContactInfo("el precio incluye todos los acabados y bodega");
  assert.deepEqual(r, []);
});

// ---------- WhatsApp y redes sociales ----------

test("detecta un link de wa.me sin protocolo", () => {
  const r = detectPossibleContactInfo("escribime por wa.me/593991234567");
  assert.deepEqual(types(r), ["WHATSAPP_LINK"]);
  assert.equal(r[0]!.suggestedAction, "BLOCK");
});

test("detecta un link de wa.me con protocolo y query string", () => {
  const r = detectPossibleContactInfo("https://wa.me/593991234567?text=hola");
  assert.deepEqual(types(r), ["WHATSAPP_LINK"]);
});

test("detecta un perfil de Instagram", () => {
  const r = detectPossibleContactInfo("seguime en instagram.com/agente.inmobiliario");
  assert.deepEqual(types(r), ["SOCIAL_LINK"]);
  assert.equal(r[0]!.confidence, "HIGH");
});

test("detecta un link de Telegram (t.me)", () => {
  const r = detectPossibleContactInfo("hablemos por t.me/juanperez");
  assert.deepEqual(types(r), ["SOCIAL_LINK"]);
});

// ---------- URLs genéricas ----------

test("detecta una URL genérica con protocolo", () => {
  const r = detectPossibleContactInfo("mirá mi sitio https://miagencia.com/contacto");
  assert.deepEqual(types(r), ["GENERIC_URL"]);
  assert.equal(r[0]!.confidence, "HIGH");
});

test("detecta un dominio conocido sin protocolo, con confianza media", () => {
  const r = detectPossibleContactInfo("tengo todas las propiedades en miagencia.com");
  assert.deepEqual(types(r), ["GENERIC_URL"]);
  assert.equal(r[0]!.confidence, "MEDIUM");
  assert.equal(r[0]!.suggestedAction, "WARN");
});

test("una URL de WhatsApp no se cuenta dos veces como URL genérica", () => {
  const r = detectPossibleContactInfo("https://wa.me/593991234567");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.type, "WHATSAPP_LINK");
});

// ---------- Teléfonos: formatos ----------

test("teléfono ecuatoriano sin separadores (09 + 8 dígitos)", () => {
  const r = detectPossibleContactInfo("mi numero es 0991234567");
  assert.deepEqual(types(r), ["PHONE_LOCAL"]);
  assert.equal(r[0]!.confidence, "HIGH");
  assert.equal(r[0]!.match, "0991234567");
});

test("teléfono ecuatoriano con espacios", () => {
  const r = detectPossibleContactInfo("llamame al 099 123 4567");
  assert.deepEqual(types(r), ["PHONE_LOCAL"]);
  assert.equal(r[0]!.confidence, "HIGH");
});

test("teléfono ecuatoriano con guiones", () => {
  const r = detectPossibleContactInfo("099-123-4567 es mi numero");
  assert.deepEqual(types(r), ["PHONE_LOCAL"]);
  assert.equal(r[0]!.confidence, "HIGH");
});

test("teléfono ecuatoriano con puntos", () => {
  const r = detectPossibleContactInfo("099.123.4567");
  assert.deepEqual(types(r), ["PHONE_LOCAL"]);
  assert.equal(r[0]!.confidence, "HIGH");
});

test("teléfono entre paréntesis (código de área estilo fijo)", () => {
  const r = detectPossibleContactInfo("(02) 234 5678");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.type, "PHONE_LOCAL");
});

test("teléfono sin el 0 inicial (9 + 8 dígitos)", () => {
  const r = detectPossibleContactInfo("whats: 991234567");
  assert.deepEqual(types(r), ["PHONE_LOCAL"]);
  assert.equal(r[0]!.confidence, "MEDIUM");
});

test("teléfono con prefijo internacional +", () => {
  const r = detectPossibleContactInfo("+593991234567");
  assert.deepEqual(types(r), ["PHONE_INTERNATIONAL"]);
  assert.equal(r[0]!.confidence, "HIGH");
});

test("teléfono con 00 + código de país reconocido", () => {
  const r = detectPossibleContactInfo("0034612345678");
  assert.deepEqual(types(r), ["PHONE_INTERNATIONAL"]);
});

test("teléfono internacional con espacios", () => {
  const r = detectPossibleContactInfo("+593 99 123 4567");
  assert.deepEqual(types(r), ["PHONE_INTERNATIONAL"]);
});

// ---------- Falsos positivos: el corazón de esta fase ----------

test("un precio con separador de miles NO se detecta como teléfono", () => {
  const r = detectPossibleContactInfo("el precio es $150.000 negociable");
  assert.deepEqual(r, []);
});

test("un precio de 7 dígitos con separador de miles NO se detecta", () => {
  const r = detectPossibleContactInfo("cuesta $1.500.000");
  assert.deepEqual(r, []);
});

test("un rango de precios con espacios alrededor del guion NO se detecta", () => {
  const r = detectPossibleContactInfo("el presupuesto es de 100.000 - 150.000 dólares");
  assert.deepEqual(r, []);
});

test("un rango de precios sin espacios alrededor del guion NO se detecta", () => {
  const r = detectPossibleContactInfo("rango 100.000-150.000");
  assert.deepEqual(r, []);
});

test("un precio de 7 dígitos sin ningún separador, seguido de la unidad, NO se detecta", () => {
  const r = detectPossibleContactInfo("la propiedad cuesta 1000000 dolares");
  assert.deepEqual(r, []);
});

test("un precio precedido por $ sin separadores NO se detecta", () => {
  const r = detectPossibleContactInfo("oferta de $1000000 por la casa");
  assert.deepEqual(r, []);
});

test("una dirección con número NO se detecta como teléfono", () => {
  const r = detectPossibleContactInfo("queda en Av. 10 de Agosto y Colón");
  assert.deepEqual(r, []);
});

test("departamento, torre y piso NO se detectan como teléfono", () => {
  const r = detectPossibleContactInfo("Depto 302, Torre B, piso 4");
  assert.deepEqual(r, []);
});

test("metros cuadrados y características inmobiliarias NO se detectan", () => {
  const r = detectPossibleContactInfo("120m², 3 habitaciones, 2 baños, 1 parqueadero");
  assert.deepEqual(r, []);
});

test("una fecha con guiones NO se detecta como teléfono", () => {
  const r = detectPossibleContactInfo("la cita quedó para el 15-12-2026");
  assert.deepEqual(r, []);
});

test("una fecha con puntos NO se detecta como teléfono", () => {
  const r = detectPossibleContactInfo("nos vemos el 15.12.2026");
  assert.deepEqual(r, []);
});

test("una fecha con barras (día/mes) ni siquiera se agrupa en un solo candidato", () => {
  const r = detectPossibleContactInfo("disponible desde el 15/12/2026");
  assert.deepEqual(r, []);
});

test("el código de un lead como el que ya muestra la propia plataforma NO se detecta", () => {
  const r = detectPossibleContactInfo("preguntame por el LEAD #B7428D20 que vi ayer");
  assert.deepEqual(r, []);
});

test("un código de propiedad alfanumérico NO se detecta", () => {
  const r = detectPossibleContactInfo("la propiedad PROP-2026-0145 sigue disponible");
  assert.deepEqual(r, []);
});

test("una secuencia corta de dígitos (menos de 7) nunca se reporta", () => {
  const r = detectPossibleContactInfo("código de referencia 4500 en el sistema");
  assert.deepEqual(r, []);
});

// ---------- Secuencias ambiguas: ni se ocultan ni se bloquean de más ----------

test("una secuencia de 7 dígitos sin contexto de precio se reporta como teléfono posible, en WARN, no BLOCK", () => {
  const r = detectPossibleContactInfo("el código es 1234567");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.type, "PHONE_LOCAL");
  assert.equal(r[0]!.suggestedAction, "WARN");
  assert.notEqual(r[0]!.suggestedAction, "BLOCK");
});

test("una agrupación rara (bloques de más de 4 dígitos) se reporta como sospechosa, no como teléfono", () => {
  // 6+6 dígitos en dos bloques — ninguna convención real de teléfono
  // agrupa así (y no tiene la forma exacta de un precio con separador de
  // miles, que exige bloques de EXACTAMENTE 3 tras el primero).
  const r = detectPossibleContactInfo("codigo 123456.654321 de referencia");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.type, "SUSPICIOUS_NUMBER_SEQUENCE");
  assert.equal(r[0]!.confidence, "LOW");
  assert.equal(r[0]!.suggestedAction, "REVIEW");
});

// ---------- Varias detecciones en un mismo mensaje ----------

test("detecta email y teléfono en el mismo mensaje, cada uno con su posición", () => {
  const text = "contactame a juan@gmail.com o al 0991234567";
  const r = detectPossibleContactInfo(text);
  assert.deepEqual(types(r), ["EMAIL", "PHONE_LOCAL"]);
  assert.equal(text.slice(r[0]!.index, r[0]!.index + r[0]!.match.length), r[0]!.match);
  assert.equal(text.slice(r[1]!.index, r[1]!.index + r[1]!.match.length), r[1]!.match);
});

test("el resultado nunca es un booleano: siempre trae tipo, confianza y acción sugerida", () => {
  const r = detectPossibleContactInfo("llamame al 0991234567");
  assert.equal(r.length, 1);
  const match = r[0]!;
  assert.equal(typeof match.type, "string");
  assert.equal(typeof match.match, "string");
  assert.equal(typeof match.index, "number");
  assert.ok(["HIGH", "MEDIUM", "LOW"].includes(match.confidence));
  assert.ok(["BLOCK", "WARN", "REVIEW"].includes(match.suggestedAction));
});

test("texto vacío no produce resultados", () => {
  assert.deepEqual(detectPossibleContactInfo(""), []);
});

test("texto sin ningún dato de contacto no produce resultados", () => {
  const r = detectPossibleContactInfo(
    "Hola, vi tu solicitud. Tengo un departamento de 3 habitaciones en Cumbayá que podría interesarte, con vista al valle y 2 parqueaderos.",
  );
  assert.deepEqual(r, []);
});

// ---------- Unicode ----------

test("normaliza dígitos de ancho completo (Unicode) antes de detectar", () => {
  // ０９９１２３４５６７ — mismos dígitos que 0991234567, en su variante de
  // ancho completo (compatibilidad Unicode) — NFKC los reduce a ASCII.
  const r = detectPossibleContactInfo("mi numero es ０９９１２３４５６７");
  assert.deepEqual(types(r), ["PHONE_LOCAL"]);
});

test("un email con letras acentuadas alrededor sigue detectándose", () => {
  const r = detectPossibleContactInfo("está disponible, escribime a maria@gmail.com");
  assert.deepEqual(types(r), ["EMAIL"]);
});

// ---------- Fase 1.1: correcciones de la revisión independiente ----------

// H1 — un teléfono dentro de la ruta de una URL ya no desaparece: la URL
// se sigue detectando y el teléfono se reporta como coincidencia aparte.
test("H1: un teléfono en la ruta de una URL sin protocolo se detecta además de la URL", () => {
  const r = detectPossibleContactInfo("mi numero esta en miagencia.com/0991234567");
  assert.deepEqual(types(r), ["GENERIC_URL", "PHONE_LOCAL"]);
  assert.equal(r[0]!.match, "miagencia.com/0991234567");
  assert.equal(r[1]!.match, "0991234567");
});

test("H1: un teléfono en la ruta de una URL con protocolo se detecta además de la URL", () => {
  const r = detectPossibleContactInfo("mira esto https://miagencia.com/0991234567");
  assert.deepEqual(types(r), ["GENERIC_URL", "PHONE_LOCAL"]);
  assert.equal(r[0]!.match, "https://miagencia.com/0991234567");
  assert.equal(r[1]!.match, "0991234567");
});

test("H1: un link de WhatsApp sigue sin duplicarse como teléfono aparte (los dígitos SON el propio contacto)", () => {
  const r = detectPossibleContactInfo("https://wa.me/593991234567");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.type, "WHATSAPP_LINK");
});

// H2 — fechas en formato ISO (año-mes-día), además de día-mes-año.
test("H2: una fecha ISO con guiones (año-mes-día) NO se detecta como teléfono", () => {
  const r = detectPossibleContactInfo("la cita quedó para el 2026-12-15");
  assert.deepEqual(r, []);
});

test("H2: una fecha ISO con puntos (año-mes-día) NO se detecta como teléfono", () => {
  const r = detectPossibleContactInfo("la cita quedó para el 2026.12.15");
  assert.deepEqual(r, []);
});

// H3 — "USD" antepuesto, igual que el símbolo "$", excluye el precio.
test("H3: un precio de 7 dígitos precedido por USD (sin $) NO se detecta como teléfono", () => {
  const r = detectPossibleContactInfo("oferta de USD 1850000 por la casa");
  assert.deepEqual(r, []);
});

test("H3: un precio con separador de miles precedido por USD NO se detecta", () => {
  const r = detectPossibleContactInfo("cuesta USD 150.000");
  assert.deepEqual(r, []);
});

test("H3: un rango de precios sin separadores precedido por USD NO se detecta", () => {
  const r = detectPossibleContactInfo("el presupuesto es USD 150000-200000");
  assert.deepEqual(r, []);
});

// H6 — index/match deben seguir apuntando al texto ORIGINAL aunque el
// mensaje contenga, antes del teléfono, un carácter de compatibilidad que
// NFKC expandiría (y que ya no usamos sobre todo el string por esto mismo).
test("H6: un carácter de compatibilidad que NFKC expandiría no desplaza el índice de un teléfono posterior", () => {
  // "ﬁ" (U+FB01, ligadura "fi") — con text.normalize("NFKC") completo se
  // expande a dos caracteres ("fi"), lo que desplazaría en 1 posición todo
  // lo que viene después. Como ya no se usa NFKC sobre todo el string,
  // este carácter se deja tal cual y el índice del teléfono no se mueve.
  const text = "ofﬁcina: 0991234567";
  const r = detectPossibleContactInfo(text);
  assert.equal(r.length, 1);
  assert.equal(r[0]!.type, "PHONE_LOCAL");
  assert.equal(r[0]!.index, text.indexOf("0991234567"));
  assert.equal(text.slice(r[0]!.index, r[0]!.index + r[0]!.match.length), r[0]!.match);
});

// H10 — la puntuación de cierre de oración ya no se incluye en el match.
test("H10: el punto final de una oración no se incluye en un link de WhatsApp detectado", () => {
  const r = detectPossibleContactInfo("Escribime a wa.me/593991234567.");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.match, "wa.me/593991234567");
});

test("H10: el punto final de una oración no se incluye en una URL genérica con ruta", () => {
  const r = detectPossibleContactInfo("Mirá la propiedad en miagencia.com/casa-123.");
  assert.equal(r.length, 1);
  assert.equal(r[0]!.match, "miagencia.com/casa-123");
});

// H9 — confirmar explícitamente que ningún teléfono sugiere BLOCK.
test("H9: ninguna detección de teléfono o secuencia sospechosa sugiere BLOCK en esta etapa", () => {
  const phoneishInputs = [
    "0991234567",
    "+593991234567",
    "0034612345678",
    "whats: 991234567",
    "el código es 1234567",
    "codigo 123456.654321 de referencia",
  ];
  const phoneTypes = new Set(["PHONE_LOCAL", "PHONE_INTERNATIONAL", "SUSPICIOUS_NUMBER_SEQUENCE"]);
  for (const input of phoneishInputs) {
    for (const match of detectPossibleContactInfo(input)) {
      if (phoneTypes.has(match.type)) {
        assert.notEqual(match.suggestedAction, "BLOCK");
      }
    }
  }
});

// ---------- Limitaciones conocidas (documentadas, NO resueltas en esta fase) ----------

test("LIMITACIÓN CONOCIDA (H4): un espacio de ancho cero entre dígitos evade la detección", () => {
  // No es un defecto de esta prueba: documenta a propósito que un carácter
  // invisible entre dígitos parte el número en bloques más cortos y puede
  // evadir el umbral mínimo de 7 dígitos por completo. No se resuelve en
  // esta fase (ver cabecera del archivo).
  const r = detectPossibleContactInfo("mi numero es 099​123​4567");
  assert.deepEqual(r, []);
});

test("LIMITACIÓN CONOCIDA (H5): dígitos arábigo-índicos (no ASCII, no ancho-completo) evaden la detección", () => {
  // normalizeFullwidthDigits solo cubre la variante de ancho completo;
  // otros sistemas de numeración Unicode no se normalizan ni se
  // reconocen. No se resuelve en esta fase (ver cabecera del archivo).
  const r = detectPossibleContactInfo("mi numero es ٠٩٩١٢٣٤٥٦٧");
  assert.deepEqual(r, []);
});
