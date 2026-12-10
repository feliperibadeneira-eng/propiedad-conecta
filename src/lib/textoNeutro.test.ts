// Candado: los textos visibles usan español neutro («tú»), sin voseo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SRC = path.resolve(import.meta.dirname, "..");

// Formas de voseo frecuentes: verbos conjugados y mandatos con acento final.
// Formas de voseo que no existen en «tú»: «podés», «elegí», «intentá»… Ojo: la «\b» de
// JavaScript no reconoce una vocal con tilde como letra, así que se usan límites de
// letra Unicode (con «i» para mayúsculas y minúsculas). Las formas que coinciden con
// «tú» («estás», «podrás») no están en la lista.
const VOSEO = new RegExp(
  "(?<![\\p{L}])(" +
    [
      "vos", "podés", "tenés", "querés", "sabés", "dejás", "preferís", "necesitás", "hacés", "vení", "andá",
      "tené", "dejá", "pagá", "cargá", "usá", "probá", "volvé", "esperá", "consultá", "confirmá", "contactá",
      "llamá", "guardá", "cambiá", "buscá", "publicá", "cerrá", "fijá", "aprovechá", "registrá", "descargá",
      "activá", "desactivá", "actualizá", "verificá", "tomá", "poné", "sacá", "mandá", "decí", "fijate",
      "acordate", "asegurate", "contanos", "avisanos", "seleccioná", "mirá", "marcá", "subí", "escribí",
      "enviá", "elegí", "completá", "revisá", "intentá", "ingresá", "agregá", "pulsá", "reintentá",
    ].join("|") +
    ")(?![\\p{L}])",
  "iu",
);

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
