// Reglas de los costos y precios editables (punto 6): validación de los
// números, lectura segura de lo guardado, formulario de Configuración y el
// aviso de links de PayPhone que quedaron con el monto anterior. Son pruebas
// puras: no usan la base de datos.
import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PRICING_LIMITS, parseWholeNumber, readWholeNumber } from "./pricing";
import { packagesWithStaleLink, parsePricingForm } from "./pricingForm";
import { PRICING_FIELDS } from "./pricingFields";
import { SETTINGS } from "./settings";

test("parseWholeNumber acepta solo enteros positivos dentro del rango", () => {
  const limits = PRICING_LIMITS.unlockCost; // 1 a 100
  assert.equal(parseWholeNumber("10", limits), 10);
  assert.equal(parseWholeNumber(" 7 ", limits), 7);
  assert.equal(parseWholeNumber("1", limits), 1);
  assert.equal(parseWholeNumber("100", limits), 100);
  for (const bad of ["", "0", "-3", "101", "10.5", "10,5", "1e2", "abc", "10 créditos", "+5", "٣", "1_0", "0x10"]) {
    assert.equal(parseWholeNumber(bad, limits), null, `«${bad}» no es válido`);
  }
  assert.equal(parseWholeNumber(10, limits), null, "solo texto");
  assert.equal(parseWholeNumber(null, limits), null);
  assert.equal(parseWholeNumber(undefined, limits), null);
  assert.equal(parseWholeNumber("0000000010", limits), null, "más de 6 cifras");
});

test("readWholeNumber usa el valor de fábrica cuando lo guardado no sirve", () => {
  assert.equal(readWholeNumber("12", PRICING_LIMITS.unlockCost, 10), 12);
  assert.equal(readWholeNumber(undefined, PRICING_LIMITS.unlockCost, 10), 10);
  assert.equal(readWholeNumber("NaN", PRICING_LIMITS.unlockCost, 10), 10);
  assert.equal(readWholeNumber("5000", PRICING_LIMITS.unlockCost, 10), 10);
});

test("cada campo editable guarda en su propio ajuste, sin repetirse", () => {
  const keys = PRICING_FIELDS.map((f) => f.def.key);
  assert.equal(new Set(keys).size, keys.length);
  // 2 costos + 3 paquetes × (precio, créditos)
  assert.equal(PRICING_FIELDS.length, 8);
  for (const field of PRICING_FIELDS) {
    assert.ok(
      parseWholeNumber(field.def.default, field.limits) !== null,
      `el valor de fábrica de ${field.def.key} debe ser válido`,
    );
  }
});

const CURRENT: Record<string, string> = Object.fromEntries(
  PRICING_FIELDS.map((f) => [f.def.key, f.def.default]),
);

function form(values: Record<string, string>) {
  return (key: string) => values[key];
}

test("parsePricingForm: un campo vacío o igual al vigente no cambia nada", () => {
  const result = parsePricingForm(
    form({ [SETTINGS.unlockCostComprar.key]: "", [SETTINGS.packageProPrice.key]: "40" }),
    CURRENT,
  );
  assert.deepEqual(result.invalid, []);
  assert.deepEqual(result.updates, {});
  assert.deepEqual(result.changes, {});
});

test("parsePricingForm: reporta los cambios con su valor anterior", () => {
  const result = parsePricingForm(
    form({ [SETTINGS.unlockCostComprar.key]: "12", [SETTINGS.packageProCredits.key]: " 55 " }),
    CURRENT,
  );
  assert.deepEqual(result.invalid, []);
  assert.deepEqual(result.updates, {
    [SETTINGS.unlockCostComprar.key]: "12",
    [SETTINGS.packageProCredits.key]: "55",
  });
  assert.deepEqual(result.changes[SETTINGS.unlockCostComprar.key], { from: "10", to: "12" });
});

test("parsePricingForm: un solo valor inválido se reporta y los demás siguen siendo válidos", () => {
  const result = parsePricingForm(
    form({
      [SETTINGS.unlockCostComprar.key]: "-1",
      [SETTINGS.unlockCostAlquilar.key]: "3",
      [SETTINGS.packageStarterPrice.key]: "10.5",
    }),
    CURRENT,
  );
  assert.deepEqual(result.invalid.sort(), [SETTINGS.unlockCostComprar.key, SETTINGS.packageStarterPrice.key].sort());
});

test("packagesWithStaleLink avisa si cambió el precio y el link quedó igual o vacío", () => {
  const stored = { STARTER: "https://ppls.me/a", PRO: "https://ppls.me/b", PREMIUM: "https://ppls.me/c" };
  const updates = { [SETTINGS.packageProPrice.key]: "45", [SETTINGS.packagePremiumPrice.key]: "80" };

  // Pro: link nuevo → sin aviso. Premium: link sin tocar → aviso.
  const stale = packagesWithStaleLink(
    updates,
    (key) => (key === "PRO" ? "https://ppls.me/nuevo" : stored[key]),
    stored,
  );
  assert.deepEqual(stale, ["PREMIUM"]);

  // Campo vacío también cuenta como «sin cambiar».
  assert.deepEqual(packagesWithStaleLink(updates, () => "", stored), ["PRO", "PREMIUM"]);

  // Cambiar solo los créditos, no el precio, no obliga a cambiar el link.
  assert.deepEqual(
    packagesWithStaleLink({ [SETTINGS.packageProCredits.key]: "60" }, () => stored.PRO, stored),
    [],
  );
});
