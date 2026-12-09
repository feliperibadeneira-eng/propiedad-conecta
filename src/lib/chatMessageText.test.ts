import { test } from "node:test";
import assert from "node:assert/strict";
import { propertyShareText } from "@/lib/chatMessageText";

test("el mensaje de propiedad compartida nombra la propiedad", () => {
  assert.equal(propertyShareText("Casa en Cumbayá"), "Compartió «Casa en Cumbayá».");
});

test("sin título (propiedad borrada o ausente) queda el texto genérico", () => {
  assert.equal(propertyShareText(null), "Compartió una propiedad.");
  assert.equal(propertyShareText(undefined), "Compartió una propiedad.");
  assert.equal(propertyShareText("   "), "Compartió una propiedad.");
});
