// Candado de código fuente (sin base de datos): las fotos de una propiedad que
// se compartió son evidencia para las devoluciones.
//
//  1. La aplicación nunca borra fotos (PropertyImage) ni propiedades (el borrado
//     de una propiedad arrastra sus fotos en cascada). «Eliminar» una foto la
//     retira: PropertyImage.retiredAt.
//  2. Toda lectura de fotos que alimenta una pantalla del agente o del
//     comprador excluye las retiradas. Solo tres archivos pueden leerlas todas
//     (por diseño): el que decide quién ve cada archivo, el expediente del
//     administrador y el que arma lo que ve el comprador (con una devolución
//     solicitada ve la versión compartida, que puede incluir fotos retiradas).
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

const files = sourceFiles(SRC).map((file) => ({
  rel: path.relative(SRC, file).split(path.sep).join("/"),
  text: readFileSync(file, "utf8"),
}));

// Pueden leer las fotos retiradas porque esa es su función.
const MAY_READ_RETIRED = new Set([
  "lib/services/propertyImageAccess.ts", // decide, por quién mira, qué foto se entrega
  "lib/services/adminCases.ts", // expediente del administrador: ve las originales
  "lib/services/buyerSharedProperties.ts", // lo que ve el comprador: actual, o la versión compartida
]);

test("la aplicación no borra fotos ni propiedades: las fotos se retiran", () => {
  const offenders: string[] = [];
  for (const { rel, text } of files) {
    if (/\bpropertyImage\s*\.\s*(delete|deleteMany)\b/.test(text)) offenders.push(`${rel}: propertyImage.delete`);
    if (/\bproperty\s*\.\s*(delete|deleteMany)\b/.test(text)) offenders.push(`${rel}: property.delete`);
  }
  assert.deepEqual(
    offenders,
    [],
    `Borrar fotos o propiedades destruye evidencia. Retira la foto (retiredAt) en lugar de borrarla:\n${offenders.join("\n")}`,
  );
});

test("toda lectura de fotos para el agente o el comprador excluye las retiradas", () => {
  const READ = /\bpropertyImage\s*\.\s*(findMany|findFirst|findUnique|findFirstOrThrow|findUniqueOrThrow|count|aggregate|groupBy)\b|\bimages\s*:/g;
  const offenders: string[] = [];
  let reads = 0;
  for (const { rel, text } of files) {
    if (MAY_READ_RETIRED.has(rel)) continue;
    for (const match of text.matchAll(READ)) {
      reads++;
      // La condición va dentro de la misma consulta: se mira lo que sigue.
      const window = text.slice(match.index, match.index + 260);
      if (!/retiredAt/.test(window)) {
        const line = text.slice(0, match.index).split("\n").length;
        offenders.push(`${rel}:${line}`);
      }
    }
  }
  assert.ok(reads >= 8, `se esperaban varias lecturas de fotos; el candado encontró ${reads}`);
  assert.deepEqual(
    offenders,
    [],
    `Estas lecturas de fotos no excluyen las retiradas (retiredAt: null):\n${offenders.join("\n")}`,
  );
});

test("los archivos que pueden leer fotos retiradas siguen existiendo (si cambian de nombre, actualiza este candado)", () => {
  const known = new Set(files.map((f) => f.rel));
  for (const rel of MAY_READ_RETIRED) assert.ok(known.has(rel), `${rel} ya no existe`);
});
