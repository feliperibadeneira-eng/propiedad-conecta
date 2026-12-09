// Inventario de las vías que pueden escribir en una base. Si alguien añade o
// cambia una, esta prueba obliga a revisarla. No abre ninguna conexión.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("los scripts de npm son exactamente los revisados", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  assert.deepEqual(scripts, {
    // Aplicación: en dev y start, solo contra una base local demostrada
    // (src/lib/databaseConnection.ts).
    dev: "next dev",
    start: "next start",
    // Migra únicamente el build de producción en Vercel, autorizado.
    build: "tsx scripts/deploy-migrations.ts && next build",
    // No abren la base.
    lint: "eslint",
    typecheck: "tsc --noEmit",
    postinstall: "prisma generate",
    "db:start": "prisma dev --name propiedad-conecta --detach",
    "deploy:keygen": "tsx scripts/deploy-keygen.ts",
    "deploy:authorize": "tsx scripts/authorize-deploy.ts",
    // Pruebas: se niegan a usar una base que no sea local.
    test: "node --import tsx scripts/run-tests.mjs",
    // Locales y verificados.
    "db:push": "tsx scripts/db.ts db push",
    "db:migrate": "tsx scripts/db.ts migrate dev",
    "db:deploy": "tsx scripts/db.ts migrate deploy",
    "db:reset": "tsx scripts/db.ts migrate reset",
    "db:status": "tsx scripts/db.ts migrate status",
    "db:studio": "tsx scripts/db.ts studio",
    "db:seed": "tsx prisma/seed.ts",
  });
});

// Prisma carga `prisma7.config.*` y `prisma.config.js` ANTES que
// prisma.config.ts: un archivo así dejaría fuera la protección sin avisar.
test("no hay otra configuración de Prisma que sustituya a la del proyecto", () => {
  const extensions = ["js", "ts", "mjs", "cjs", "mts", "cts"];
  const bases = [
    "prisma7.config",
    "prisma.config",
    join(".config", "prisma7"),
    join(".config", "prisma"),
    join(".config", "prisma.config"),
  ];
  const found = bases
    .flatMap((base) =>
      extensions.flatMap((e) => [`${base}.${e}`, join(base, `index.${e}`)]),
    )
    .filter((path) => existsSync(path));
  assert.deepEqual(found, ["prisma.config.ts"]);
});

test("los scripts del repositorio son los revisados", () => {
  assert.deepEqual(readdirSync("scripts").sort(), [
    "authorize-deploy.ts",
    "db.ts",
    "deploy-key-path.ts",
    "deploy-keygen.ts",
    "deploy-migrations.ts",
    "prisma-guard.ts",
    // Solo lanza las pruebas; no abre la base.
    "run-tests.mjs",
  ]);
  assert.deepEqual(
    readdirSync("prisma")
      .filter((name) => name.endsWith(".ts"))
      .sort(),
    ["create-first-admin.ts", "secure-demo-accounts.ts", "seed.ts"],
  );
  // El build nombra la configuración al migrar.
  assert.match(readFileSync("scripts/deploy-migrations.ts", "utf8"), /"--config", config/);
});
