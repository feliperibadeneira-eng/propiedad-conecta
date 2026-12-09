// Impide que vuelvan a publicarse contraseñas literales en código o
// documentación. Los archivos de pruebas quedan fuera: usan contraseñas de
// usuarios temporales en bases de datos de prueba.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (path.endsWith(join("src", "generated"))) return [];
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const CODE = [...files(join(ROOT, "src")), ...files(join(ROOT, "prisma"))].filter(
  (f) => /\.(ts|tsx|mjs|js)$/.test(f) && !f.endsWith(".test.ts"),
);
const DOCS = [
  ...readdirSync(ROOT).filter((f) => f.endsWith(".md") && !f.startsWith("plan-tecnico")),
  ".env.example",
].map((f) => join(ROOT, f));

const LITERAL_IN_CODE = /password\w*\s*[:=]\s*(["'`])(?![^"'`]*\$\{)[^"'`\s]{6,}\1/i;
const LITERAL_IN_HASH = /hashPassword\(\s*["'`]/;
const LITERAL_IN_DOCS = /(contraseña|password)[^\n`]{0,20}`[^`\s<>]{6,}`/i;

function offenders(paths: string[], patterns: RegExp[]) {
  return paths.flatMap((path) =>
    readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, i) =>
        patterns.some((p) => p.test(line)) ? [`${path.slice(ROOT.length + 1)}:${i + 1}`] : [],
      ),
  );
}

test("el código no contiene contraseñas literales", () => {
  // Solo se informa archivo y línea, nunca el valor.
  assert.deepEqual(offenders(CODE, [LITERAL_IN_CODE, LITERAL_IN_HASH]), []);
});

test("la documentación no publica contraseñas", () => {
  assert.deepEqual(offenders(DOCS, [LITERAL_IN_DOCS]), []);
});

test("los patrones detectan el formato que se había publicado", () => {
  const sample = ["const DEMO_PASSWORD = ", '"ejemplo-ficticio";'].join("");
  assert.ok(LITERAL_IN_CODE.test(sample));
  assert.ok(LITERAL_IN_DOCS.test("Cuentas (contraseña `ejemplo-ficticio`):"));
  assert.ok(!LITERAL_IN_CODE.test("const password = generateRandomPassword();"));
});
