// Candados de la tarjeta de «Mis leads», el enlace «Para agentes» y el chat visible.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (relative: string) => readFileSync(path.resolve(import.meta.dirname, "..", relative), "utf8");

const LEADS = "app/dashboard/agent/leads/purchased/page.tsx";

test("toda la tarjeta de «Mis leads» lleva a la ficha, con un solo enlace que la cubre", () => {
  const page = read(LEADS);
  // El enlace del nombre se extiende sobre la tarjeta y la tarjeta es su referencia.
  assert.match(page, /after:absolute after:inset-0/);
  assert.match(page, /<Card key=\{p\.id\} interactive className="relative p-5">/);
  // Los controles quedan por encima; su contenedor no roba los clics del espacio vacío.
  assert.match(page, /const ABOVE_CARD_LINK = "relative z-10 pointer-events-none \[&>\*\]:pointer-events-auto"/);
  assert.ok(page.split("${ABOVE_CARD_LINK}").length - 1 >= 2, "el contacto y la fila de botones van por encima");
  // Los diálogos de «Pedir contacto» van elevados.
  assert.match(page, /<div className="relative z-10">\s*<ContactReleaseRequestCard/);
});

test("la tarjeta no envuelve controles dentro de un enlace (nada de enlaces anidados)", () => {
  const page = read(LEADS);
  const card = page.slice(page.indexOf("<Card key={p.id}"), page.indexOf("</Card>", page.indexOf("<Card key={p.id}")));
  // Ningún <Link> o <a> abre antes de que cierre el anterior.
  let depth = 0;
  for (const tag of card.match(/<\/?(Link|a)\b/g) ?? []) {
    depth += tag.startsWith("</") ? -1 : 1;
    assert.ok(depth <= 1, "un enlace dentro de otro enlace");
  }
});

test("«Ver conversación» es el botón principal de la tarjeta y va primero", () => {
  const page = read(LEADS);
  const chat = page.indexOf("Ver conversación");
  assert.ok(chat !== -1);
  assert.ok(chat < page.indexOf("<WhatsAppButton"), "va antes que WhatsApp");
  assert.match(page.slice(page.lastIndexOf("<Link", chat), chat), /buttonClasses\("primary", "sm"\)/);
  assert.equal(page.split("Ver conversación").length - 1, 1, "un solo botón de conversación");
});

test("en la ficha del lead el chat va antes que «Tus propiedades»", () => {
  const page = read("app/dashboard/agent/leads/purchased/[id]/page.tsx");
  assert.ok(page.indexOf("<ChatPanel") !== -1);
  assert.ok(page.indexOf("<ChatPanel") < page.indexOf("Tus propiedades"));
});

test("«Para agentes» lleva al marketplace solo al agente; los demás, al registro de agentes", () => {
  const nav = read("components/PublicNav.tsx");
  assert.match(nav, /user\?\.role === "AGENT" \? "\/dashboard\/agent\/leads" : "\/agente\/registro"/);
  assert.match(nav, /<Link href=\{agentHref\}/);
  assert.doesNotMatch(nav, /<Link href="\/dashboard\/agent\/leads"/);
});

test("el registro de agentes ofrece «¿Ya tienes cuenta?» y no se muestra a un agente con sesión", () => {
  const page = read("app/agente/registro/page.tsx");
  assert.match(page, /¿Ya tienes cuenta\?/);
  assert.match(page, /href="\/login"/);
  assert.match(page, /user\?\.role === "AGENT"\) redirect\("\/dashboard\/agent\/leads"\)/);
});
