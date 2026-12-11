// Candados de los costos y paquetes editables (punto 6): que no vuelva a
// quedar ningún precio escrito a fuego, que lo que edita el administrador se
// valide antes de guardarse y que el agente nunca pague un valor distinto al
// que vio en pantalla.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (relative: string) => readFileSync(path.resolve(root, relative), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (name === "generated") return [];
    return statSync(full).isDirectory() ? sourceFiles(full) : full.endsWith(".ts") || full.endsWith(".tsx") ? [full] : [];
  });
}

test("ya no existe ninguna tabla de precios escrita en el código", () => {
  assert.doesNotMatch(read("lib/services/credits.ts"), /COMPRAR:\s*10|ALQUILAR:\s*2/);
  for (const file of sourceFiles(root).filter((f) => !f.endsWith(".test.ts"))) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /CREDIT_PACKAGES/, `${path.relative(root, file)} sigue usando la tabla fija`);
  }
});

test("el costo del desbloqueo se lee dentro de la transacción del cobro y en un solo lugar", () => {
  const purchase = read("lib/services/purchase.ts");
  const calls = purchase.match(/getUnlockCost\(/g) ?? [];
  assert.equal(calls.length, 1, "un único lugar decide cuánto se cobra");
  assert.match(purchase, /await getUnlockCost\(request\.operationType, tx\)/);
  // La devolución devuelve lo que costó ENTONCES (lo guardado en la compra), no el costo de hoy.
  assert.match(purchase, /increment: lp\.creditsUsed/);
  assert.match(purchase, /creditsUsed: cost/);
});

test("el costo del desbloqueo se calcula una vez por lista, no por fila", () => {
  assert.match(read("lib/services/leads.ts"), /const unlockCosts = await getUnlockCosts\(\)/);
  assert.match(read("lib/services/propertyMatching.ts"), /const unlockCosts = await getUnlockCosts\(\)/);
});

test("el diálogo de desbloqueo manda el costo que mostró y la acción lo verifica", () => {
  // Va como argumento ligado a la acción (no como campo del formulario).
  assert.match(
    read("app/dashboard/agent/leads/[id]/UnlockDialog.tsx"),
    /unlockLeadAction\.bind\(null, requestId, propertyId, unlockCost\)/,
  );
  const action = read("app/dashboard/agent/leads/[id]/actions.ts");
  assert.match(action, /expectedCost: number,/);
  assert.match(action, /^\s+expectedCost,$/m);
});

test("el diálogo de compra de créditos manda el precio y los créditos que mostró y la acción los verifica", () => {
  const dialog = read("app/dashboard/agent/creditos/BuyCreditsDialog.tsx");
  assert.match(dialog, /name="expectedPrice"\s+value=\{price\}/);
  assert.match(dialog, /name="expectedCredits"\s+value=\{credits\}/);
  const action = read("app/dashboard/agent/creditos/actions.ts");
  assert.match(action, /formData\.get\("expectedPrice"\)/);
  assert.match(action, /formData\.get\("expectedCredits"\)/);
  assert.match(action, /e instanceof PurchaseError/);
});

test("la pantalla de créditos del agente muestra los valores vigentes, no una tabla fija", () => {
  const page = read("app/dashboard/agent/creditos/page.tsx");
  assert.match(page, /getCreditPackages\(\)/);
  assert.match(page, /getUnlockCosts\(\)/);
  assert.match(page, /payphoneLinkByPackage\[key\]/);
});

test("guardar la configuración valida los costos y precios antes de guardar nada, y el ciclo genérico no los guarda sin validar", () => {
  const action = read("app/admin/configuracion/actions.ts");
  const validate = action.indexOf("parsePricingForm(");
  const redirectOnError = action.indexOf("/admin/configuracion?error=");
  const firstSave = action.indexOf("setSetting(");
  assert.ok(validate > -1 && redirectOnError > validate, "se valida y se corta si hay un valor inválido");
  assert.ok(firstSave > redirectOnError, "ningún ajuste se guarda antes de validar");
  assert.match(action, /if \(PRICING_FIELD_BY_KEY\.has\(def\.key\)\) continue;/);
  // Deja constancia de qué cambió (valor anterior y nuevo).
  assert.match(action, /metadata:[\s\S]*pricing: pricing\.changes/);
});

test("la pantalla de configuración solo pinta nombres de campos conocidos en el aviso de error", () => {
  const page = read("app/admin/configuracion/page.tsx");
  assert.match(page, /PRICING_FIELD_BY_KEY\.get\(key\)/);
  // Lo que llega por la dirección nunca se muestra tal cual.
  assert.doesNotMatch(page, /\{query\.error\}/);
  // Cada paquete lleva su precio, sus créditos y su link de PayPhone juntos.
  assert.match(page, /name=\{setting\.payphoneLink\.key\}/);
  assert.match(page, /name=\{setting\.price\.key\}/);
  assert.match(page, /name=\{setting\.credits\.key\}/);
});

test("los links de PayPhone siguen guardados con las mismas claves de antes (se conserva lo ya cargado)", () => {
  const settings = read("lib/settings.ts");
  assert.match(settings, /payphoneLinkStarter:\s*\{\s*key:\s*"payphone_link_10_credits"/);
  assert.match(settings, /payphoneLinkPro:\s*\{\s*key:\s*"payphone_link_50_credits"/);
  assert.match(settings, /payphoneLinkPremium:\s*\{\s*key:\s*"payphone_link_100_credits"/);
});
