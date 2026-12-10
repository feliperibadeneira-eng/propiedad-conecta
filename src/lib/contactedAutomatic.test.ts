// Candado de código fuente (sin base de datos): el botón «Contacté al lead» ya no
// existe. El lead pasa a «Contactada» solo, con el primer mensaje del agente en el
// chat (conversation.ts). Si volviera un botón o una acción que marque
// «contactado» a mano, el agente podría reiniciar el plazo de la devolución o
// saltarse el chat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const SRC = path.resolve(import.meta.dirname, "..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "generated") continue; // cliente de Prisma generado
      sourceFiles(full, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

test("ninguna pantalla ni acción ofrece marcar «Contacté al lead» a mano", () => {
  const offenders = sourceFiles(SRC).filter((file) => {
    const text = readFileSync(file, "utf8");
    // Los comentarios que explican por qué ya no existe son válidos.
    const code = text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    return /markAgentContacted|markContactedAction|Contacté al lead/.test(code);
  });
  assert.deepEqual(offenders.map((f) => path.relative(SRC, f)), []);
});

test("las dos formas de escribirle al comprador pasan por la marca automática", () => {
  const text = readFileSync(path.join(SRC, "lib", "services", "conversation.ts"), "utf8");
  const calls = text.match(/markContactedByFirstAgentMessage\(tx/g) ?? [];
  assert.equal(calls.length, 2, "mensaje de texto y compartir propiedad");
  assert.match(text, /status: "PURCHASED"/, "solo parte de «Comprada»: no reinicia el plazo ni retrocede");
});
