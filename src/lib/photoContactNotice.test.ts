import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { PHOTO_CONTACT_NOTICE, REFUND_PHOTO_CONTACT_RULE } from "./photoContactNotice";

const SRC = path.resolve(import.meta.dirname, "..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

test("los textos avisan que las fotos con datos de contacto invalidan la devolución", () => {
  assert.match(PHOTO_CONTACT_NOTICE, /agencias/);
  assert.match(PHOTO_CONTACT_NOTICE, /tel[ée]fonos/);
  assert.match(PHOTO_CONTACT_NOTICE, /devoluci[oó]n de ese lead no ser[aá] v[aá]lida/);
  assert.match(REFUND_PHOTO_CONTACT_RULE, /devoluci[oó]n no es v[aá]lida/);
  assert.match(REFUND_PHOTO_CONTACT_RULE, /agencias/);
});

// Cualquier pantalla donde el agente adjunta fotos (PhotoPicker) tiene que
// mostrar el aviso. Si alguien agrega otra pantalla de subida y olvida el aviso,
// este test falla.
test("toda pantalla que usa PhotoPicker muestra el aviso de datos de contacto", () => {
  const offenders: string[] = [];
  let usages = 0;
  for (const file of sourceFiles(SRC)) {
    if (path.basename(file) === "PhotoPicker.tsx") continue;
    const text = readFileSync(file, "utf8");
    if (!/<PhotoPicker\b/.test(text)) continue;
    usages++;
    if (!/<PhotoContactNotice\s*\/>/.test(text)) offenders.push(path.relative(SRC, file));
  }
  assert.ok(usages >= 2, "se esperaban al menos dos pantallas con PhotoPicker (alta y edición)");
  assert.deepEqual(offenders, [], `Estas pantallas adjuntan fotos sin el aviso: ${offenders.join(", ")}`);
});

test("la política «Protección del lead» incluye la regla de las fotos", () => {
  const page = readFileSync(
    path.join(SRC, "app/dashboard/agent/leads/purchased/[id]/page.tsx"),
    "utf8",
  );
  assert.match(page, /\{REFUND_PHOTO_CONTACT_RULE\}/);
});
