// Candado de código fuente (sin base de datos): el comprador no recibe el teléfono,
// el WhatsApp ni el correo del agente por el solo hecho de que el agente compró el
// lead. Debe pedirlo y el agente aprobarlo (Camino B de purchase.ts); lo que llega
// a su pantalla sale únicamente de buyerAgentContactView (contactAccess.ts), que
// solo entrega los medios aprobados. Si una pantalla del comprador volviera a leer
// esos campos directamente, el comprador podría saltarse la solicitud.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const BUYER_DIR = path.resolve(import.meta.dirname, "..", "app", "dashboard", "buyer");

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) files(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

// Los comentarios que explican la regla son válidos.
function code(file: string): string {
  return readFileSync(file, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

test("ninguna pantalla del comprador lee el contacto del agente directamente", () => {
  const offenders = files(BUYER_DIR).filter((file) =>
    /agentPhone|agentWhatsapp|agentEmail|agent\.whatsapp|agent\.user\.(phone|email)/.test(code(file)),
  );
  assert.deepEqual(offenders.map((f) => path.relative(BUYER_DIR, f)), []);
});

test("los enlaces de WhatsApp, llamada y correo solo existen en el bloque que muestra lo aprobado", () => {
  const offenders = files(BUYER_DIR).filter((file) => {
    if (path.basename(file) === "ExternalContactBlock.tsx") return false;
    return /mailto:|tel:|buildWhatsAppLink|wa\.me/.test(code(file));
  });
  assert.deepEqual(offenders.map((f) => path.relative(BUYER_DIR, f)), []);
});

test("la pantalla del comprador arma el contacto del agente con buyerAgentContactView", () => {
  const page = code(path.join(BUYER_DIR, "solicitudes", "[id]", "page.tsx"));
  assert.match(page, /buyerAgentContactView\(/);
});
