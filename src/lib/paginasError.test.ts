// Candados de las páginas de error: existen, están en español y no enseñan detalles técnicos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const APP = path.resolve(import.meta.dirname, "..", "app");
const read = (file: string) => readFileSync(path.join(APP, file), "utf8");

test("hay una página de error, una de error general y una de «no encontrada»", () => {
  for (const file of ["error.tsx", "global-error.tsx", "not-found.tsx"]) {
    assert.ok(existsSync(path.join(APP, file)), `${file} existe`);
  }
});

test("las páginas de error son componentes de cliente (lo exige Next) y la general lleva su <html lang=\"es\">", () => {
  assert.match(read("error.tsx"), /^"use client";/);
  assert.match(read("global-error.tsx"), /^"use client";/m);
  assert.match(read("global-error.tsx"), /<html lang="es">/);
});

test("ninguna enseña el detalle técnico del fallo, solo el código", () => {
  for (const file of ["error.tsx", "global-error.tsx"]) {
    const text = read(file);
    assert.doesNotMatch(text, /error\.message|error\.stack|String\(error\)/, `${file} no muestra el detalle`);
    assert.match(text, /error\.digest/, `${file} muestra el código del error`);
  }
});

test("los textos están en español neutro, sin restos del inglés de Next", () => {
  for (const file of ["error.tsx", "global-error.tsx", "not-found.tsx", "../components/ErrorScreen.tsx"]) {
    const text = read(file);
    assert.doesNotMatch(text, /Reload|couldn.t load|Something went wrong|Try again|not be found/i, file);
  }
  assert.match(read("error.tsx"), /Intentar de nuevo/);
  assert.match(read("not-found.tsx"), /No encontramos esta página/);
  assert.match(read("error.tsx"), /Inténtalo de nuevo/);
});
