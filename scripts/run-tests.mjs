// Ejecuta todos los archivos *.test.ts bajo src/ (lo usa `npm test`).
//
// No se usa un glob en package.json: en `sh`, el shell de npm, `**` equivale a
// `*` y solo baja un nivel de carpetas; Node 20 no expande globs en
// `node --test`; y desde Node 21 una ruta con corchetes (`[id]`) se lee como
// patrón y ese archivo se omite sin avisar. `run({ files })` toma cada ruta al
// pie de la letra.
import { readdirSync } from "node:fs";
import path from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";

const files = readdirSync("src", { recursive: true })
  .filter((file) => file.endsWith(".test.ts"))
  .map((file) => path.join("src", file))
  .sort();

if (files.length === 0) {
  console.error("No se encontró ningún archivo *.test.ts bajo src/.");
  process.exit(1);
}

// De a un archivo por vez: varias pruebas comparten la misma base de datos.
run({ files, concurrency: 1 })
  .on("test:fail", (event) => {
    // `run()` no fija el código de salida por sí solo.
    if (!event.todo) process.exitCode = 1;
  })
  .compose(new spec())
  .pipe(process.stdout);
