// Candado: los textos visibles usan español neutro («tú»), sin voseo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SRC = path.resolve(import.meta.dirname, "..");

// Formas de voseo frecuentes: verbos conjugados y mandatos con acento final.
// Ojo: las formas de «tú» («Marca», «Ingresa») y de voseo («Marcá», «Ingresá») solo
// se distinguen por la tilde, así que aquí van únicamente las formas con tilde.
const VOSEO =
  /\b(podés|tenés|querés|sabés|dejás|preferís|necesitás|hacés|Seleccioná|Contanos|Avisanos|Mirá|Marcá|Subí|Escribí|Enviá|Elegí|Completá|Revisá|Intentá|Ingresá|Agregá|Pulsá|Fijate|Acordate|Tené)\b/;

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(SRC, dir), { recursive: true })
    .map(String)
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.includes("generated"))
    .map((f) => path.join(dir, f));
}

test("ningún texto del código usa voseo", () => {
  const offenders: string[] = [];
  for (const file of [...sourceFiles("app"), ...sourceFiles("components"), ...sourceFiles("lib")]) {
    // Solo se mira el texto entre comillas o plantillas, no los nombres de variables.
    const lines = readFileSync(path.join(SRC, file), "utf8").split("\n");
    lines.forEach((line, i) => {
      if (line.trimStart().startsWith("//") || line.trimStart().startsWith("*")) return;
      if (VOSEO.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(offenders, []);
});
