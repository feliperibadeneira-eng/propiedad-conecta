// Candado de código fuente (sin base de datos): pantallas de carga del panel.
//
// Next.js muestra el `loading.tsx` solo cuando cambia la ruta hija directa de la
// carpeta donde está. Si «dashboard/agent» tiene rutas hijas (leads, creditos…)
// y no tiene su propio `loading.tsx`, al hacer clic dentro del panel la pantalla
// vieja queda quieta hasta que el servidor responde, y parece que no pasó nada.
// Este candado exige uno en cada carpeta del panel que tenga rutas hijas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const APP = path.resolve(import.meta.dirname, "..", "app");
const PANELES = ["dashboard", "admin"];

function hasPageBelow(dir: string): boolean {
  return readdirSync(dir).some((name) => {
    const full = path.join(dir, name);
    if (!statSync(full).isDirectory()) return false;
    return existsSync(path.join(full, "page.tsx")) || hasPageBelow(full);
  });
}

function foldersWithChildRoutes(dir: string, out: string[] = []): string[] {
  if (hasPageBelow(dir)) out.push(dir);
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) foldersWithChildRoutes(full, out);
  }
  return out;
}

test("cada carpeta del panel con rutas hijas tiene su pantalla de carga", () => {
  const missing = PANELES.flatMap((panel) => foldersWithChildRoutes(path.join(APP, panel)))
    .filter((dir) => !existsSync(path.join(dir, "loading.tsx")))
    .map((dir) => path.relative(APP, dir));
  assert.deepEqual(missing, []);
});

test("el candado ve las carpetas esperadas (no pasa vacío)", () => {
  const found = PANELES.flatMap((panel) => foldersWithChildRoutes(path.join(APP, panel))).map((dir) =>
    path.relative(APP, dir),
  );
  for (const expected of [
    "dashboard",
    path.join("dashboard", "agent"),
    path.join("dashboard", "agent", "leads"),
    path.join("dashboard", "buyer"),
    "admin",
    path.join("admin", "devoluciones"),
  ]) {
    assert.ok(found.includes(expected), `debería exigir pantalla de carga en ${expected}`);
  }
});
