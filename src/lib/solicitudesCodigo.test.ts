// Candados del código de solicitud y de la página de solicitudes compatibles: que cada
// pantalla siga mostrando lo que el agente y el administrador necesitan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (relative: string) => readFileSync(path.resolve(import.meta.dirname, "..", relative), "utf8");

test("el código de la solicitud aparece donde se necesita", () => {
  assert.match(read("components/LeadCard.tsx"), /SOLICITUD #\{requestCode\(id\)\}/);
  assert.match(read("components/PropertyMatchCard.tsx"), /SOLICITUD #\{requestCode\(id\)\}/);
  assert.match(read("app/dashboard/agent/leads/[id]/page.tsx"), /Solicitud #\{requestCode\(request\.id\)\}/);
  assert.match(read("app/admin/solicitudes/page.tsx"), /SOLICITUD #\{requestCode\(r\.id\)\}/);
  assert.match(read("app/admin/devoluciones/page.tsx"), /SOLICITUD #/);
  assert.match(read("app/admin/devoluciones/[id]/page.tsx"), /SOLICITUD #\{requestCode\(lead\.request\.id\)\}/);
});

test("el código de la solicitud no se confunde con el «LEAD #» de la compra", () => {
  // El LEAD # sale del id de la compra y se deja como está.
  assert.match(read("app/dashboard/agent/leads/purchased/page.tsx"), /LEAD #\{p\.id\.slice\(0, 8\)/);
  assert.doesNotMatch(read("components/LeadCard.tsx"), /LEAD #/);
});

test("el marketplace del agente tiene la caja «Código de solicitud» y lee la dirección con el validador", () => {
  const page = read("app/dashboard/agent/leads/page.tsx");
  assert.match(page, /name="codigo"/);
  assert.match(page, /parseAgentLeadQuery\(sp\)/);
  // Ya no se castea lo que llega por la dirección a los tipos de la base de datos.
  assert.doesNotMatch(page, /as OperationType/);
  assert.doesNotMatch(page, /as PropertyType/);
  assert.doesNotMatch(page, /as LeadSort/);
  assert.doesNotMatch(page, /Number\(sp\./);
});

test("si buscó un código, se le dice si ya la desbloqueó, si está mal escrito o si no hay", () => {
  const page = read("app/dashboard/agent/leads/page.tsx");
  assert.match(page, /Ya desbloqueaste la solicitud/);
  assert.match(page, /Ese código no es válido/);
  assert.match(page, /No encontramos una solicitud disponible con el código/);
  assert.match(page, /findOwnPurchaseByRequestCode/);
});

test("el buscador del administrador avisa que también acepta el código", () => {
  assert.match(read("app/admin/solicitudes/page.tsx"), /Nombre, correo, teléfono o código/);
});

test("la tarjeta de compatibles muestra costo, cupos y razones, y sigue sin mostrar contacto", () => {
  const card = read("components/PropertyMatchCard.tsx");
  assert.match(card, /unlockCost/);
  assert.match(card, /cupos libres/);
  assert.match(card, /<MatchReasons reasons=\{reasons\}/);
  assert.match(card, /PROPERTY_TYPE_LABELS\[propertyType\]/);
  assert.doesNotMatch(card, /contactName|contactPhone|contactEmail/);
});

test("la ficha del lead usa el puntaje de la propiedad de origen cuando llega desde compatibles", () => {
  const page = read("app/dashboard/agent/leads/[id]/page.tsx");
  assert.match(page, /passesHardGates\(originProperty, request\)/);
  assert.match(page, /calculatePropertyMatchScore\(originProperty, request\)/);
  assert.match(page, /\{propertyMatch\.score\} pts/);
  assert.match(page, /<MatchReasons reasons=\{propertyMatch\.reasons\}/);
});

test("la lista de compatibles avisa que no incluye lo ya desbloqueado ni lo lleno", () => {
  assert.match(read("app/dashboard/agent/propiedades/[id]/solicitudes/page.tsx"), /ya desbloqueaste/);
});
