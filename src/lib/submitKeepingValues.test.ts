import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SubmitEvent } from "react";
import { submitKeepingValues } from "./submitKeepingValues";

test("cancela el envío nativo y entrega los datos del formulario", (t) => {
  // Node no tiene un DOM: se sustituye FormData para ver de dónde salen los datos.
  const original = globalThis.FormData;
  class FakeFormData {
    constructor(readonly form: unknown) {}
  }
  globalThis.FormData = FakeFormData as unknown as typeof FormData;
  t.after(() => {
    globalThis.FormData = original;
  });

  const form = {};
  const steps: string[] = [];
  const received: unknown[] = [];
  const event = {
    currentTarget: form,
    preventDefault: () => steps.push("preventDefault"),
  } as unknown as SubmitEvent<HTMLFormElement>;

  submitKeepingValues((data) => {
    steps.push("dispatch");
    received.push(data);
  })(event);

  // Sin preventDefault, React ejecutaría `action` y vaciaría el formulario.
  assert.deepEqual(steps, ["preventDefault", "dispatch"]);
  assert.equal((received[0] as FakeFormData).form, form);
});

// Formularios que usan useActionState pero no tienen nada que conservar.
const WITHOUT_FIELDS = [
  "app/dashboard/agent/leads/[id]/UnlockDialog.tsx",
  "app/dashboard/agent/leads/purchased/[id]/SharePropertyButton.tsx",
];

test("los formularios con useActionState conservan lo escrito", () => {
  const src = path.resolve(import.meta.dirname, "..");
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith(".tsx"),
  );
  let checked = 0;

  for (const file of files) {
    const code = readFileSync(path.join(src, file), "utf8");
    const dispatchers = [...code.matchAll(/\[\s*\w+,\s*(\w+)[^\]]*\]\s*=\s*useActionState\b/g)];
    if (dispatchers.length === 0) continue;

    if (WITHOUT_FIELDS.includes(file)) {
      assert.doesNotMatch(
        code,
        /<(input|select|textarea)\b/,
        `${file} ahora tiene campos: usa submitKeepingValues y quítalo de la lista`,
      );
      continue;
    }

    for (const [, name] of dispatchers) {
      const actions = code.split(`action={${name}}`).length - 1;
      const handlers = code.split(`onSubmit={submitKeepingValues(${name})}`).length - 1;
      assert.ok(actions > 0, `${file}: no se encontró action={${name}}`);
      assert.equal(handlers, actions, `${file}: falta onSubmit={submitKeepingValues(${name})}`);
      checked += 1;
    }
  }

  // Evita que la prueba pase sin revisar nada si cambia la forma de escribirlos.
  assert.ok(checked >= 11, `solo se revisaron ${checked} formularios`);
});
