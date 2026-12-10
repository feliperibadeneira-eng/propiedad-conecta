// La regla de qué contactos no se pueden escribir: pura, sin base de datos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCKED_CONTACT_LABELS, findBlockedContact } from "./contactPolicy";

const kind = (text: string) => findBlockedContact(text)?.kind ?? null;

test("teléfonos celulares y fijos, con cualquier formato común, se bloquean", () => {
  for (const text of [
    "0991234567",
    "Mi número es 0987654321",
    "Llámame al 099 123 4567",
    "099-123-4567",
    "+593 99 123 4567",
    "+593991234567",
    "00593 99 123 4567",
    "593 99 123 4567",
    "(02) 345 6789",
    "02 345 6789",
    "04-2345678",
    "Te contacto al 0998887766 si prefieres",
    "Mi fijo es 2456789",
    "Escríbeme al 991234567",
  ]) {
    assert.equal(kind(text), "PHONE", text);
  }
});

test("correos, enlaces de WhatsApp, redes y enlaces siguen bloqueados, cada uno con su nombre", () => {
  assert.equal(kind("Escríbeme a juan.perez@gmail.com"), "EMAIL");
  assert.equal(kind("Mejor hablemos por wa.me/593987654321"), "WHATSAPP_LINK");
  assert.equal(kind("Mi perfil: instagram.com/juanperez"), "SOCIAL_LINK");
  assert.equal(kind("Mira https://miagencia.com/casa-123"), "LINK");
  assert.equal(BLOCKED_CONTACT_LABELS.PHONE, "un teléfono");
  assert.equal(BLOCKED_CONTACT_LABELS.EMAIL, "un email");
});

test("los números normales del negocio inmobiliario pasan", () => {
  for (const text of [
    "Departamento de 3 habitaciones y 2 baños, 120 m2, cerca del Quicentro",
    "Presupuesto entre $120.000 y $150.000",
    "Hasta 200000 USD",
    "La propiedad cuesta 1500000 dólares",
    "Pago contado 85000 más crédito BIESS de 120000",
    "Mi presupuesto es 1.250.000",
    "Entrada de $45.000 y cuotas de $780 mensuales",
    "Terreno de 1500 m2 con 12.5 m de frente",
    "Casa de 2 pisos construida en 2019",
    "Estoy en el piso 12 torre 3 oficina 405",
    "Ref. PROP-2026-0145",
    "Visita el 15-12-2026 a las 10:30",
    "Hola, buenos días. ¿Sigue disponible?",
  ]) {
    assert.equal(findBlockedContact(text), null, text);
  }
});

test("un presupuesto de 7 u 8 dígitos pegados pasa solo con una palabra de dinero", () => {
  for (const text of [
    "Presupuesto máximo 1850000",
    "Hasta 1850000 negociable",
    "Presupuesto entre 1850000 y 2100000",
    "Precio 1850000",
    "El valor es 12500000",
    "Busco hasta 1850000",
  ]) {
    assert.equal(findBlockedContact(text), null, text);
  }
});

test("la excepción de dinero no deja pasar un teléfono", () => {
  // Sin palabra de dinero.
  assert.equal(kind("1850000"), "PHONE");
  assert.equal(kind("Escríbeme al 2456789"), "PHONE");
  // Con una palabra de contacto entre la de dinero y el número.
  assert.equal(kind("Hasta mañana, llámame al 2456789"), "PHONE");
  assert.equal(kind("Precio por WhatsApp 2456789"), "PHONE");
  // Con una palabra de dinero de otra oración.
  assert.equal(kind("Hasta luego. 2456789"), "PHONE");
  // Con 9 o 10 dígitos (celulares) la palabra de dinero no cambia nada.
  assert.equal(kind("Presupuesto 0991234567"), "PHONE");
  assert.equal(kind("Hasta 991234567"), "PHONE");
  // 8 dígitos con 0 inicial no es un precio.
  assert.equal(kind("Precio 09123456"), "PHONE");
});

test("un mensaje con un precio y un teléfono se bloquea por el teléfono", () => {
  assert.equal(kind("Presupuesto máximo 1850000, mi cel 0991234567"), "PHONE");
});

test("devuelve el texto exacto encontrado", () => {
  assert.equal(findBlockedContact("Llámame al 099 123 4567 por favor")?.match, "099 123 4567");
});
