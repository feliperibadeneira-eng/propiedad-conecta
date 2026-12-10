// Nombres de personas (sin base de datos): unir, separar y ocultar el apellido.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanNamePart, joinFullName, maskedPersonName, splitLegacyName } from "./personName";

test("limpia espacios al borde y repetidos", () => {
  assert.equal(cleanNamePart("  Ana   María "), "Ana María");
  assert.equal(joinFullName("  Ana   María ", " Pérez  Soto "), "Ana María Pérez Soto");
});

test("cuenta separada: todos los nombres y la inicial del primer apellido", () => {
  assert.equal(maskedPersonName({ fullName: "Luis Morales", firstNames: "Luis", lastNames: "Morales" }), "Luis M...");
  assert.equal(
    maskedPersonName({
      fullName: "María Fernanda Ortiz Vega",
      firstNames: "María Fernanda",
      lastNames: "Ortiz Vega",
    }),
    "María Fernanda O...",
  );
});

test("la inicial va en mayúscula y respeta letras con tilde y la eñe", () => {
  assert.equal(maskedPersonName({ fullName: "Ana Ñúñez", firstNames: "Ana", lastNames: "Ñúñez" }), "Ana Ñ...");
  assert.equal(maskedPersonName({ fullName: "Ana ávila", firstNames: "Ana", lastNames: "ávila" }), "Ana Á...");
});

test("un nombre de una sola palabra se deja tal cual", () => {
  assert.equal(maskedPersonName({ fullName: "Luis" }), "Luis");
  assert.equal(maskedPersonName({ fullName: "  Luis  " }), "Luis");
});

test("cuenta anterior (sin datos separados): primera palabra e inicial de la última", () => {
  assert.equal(maskedPersonName({ fullName: "Luis Morales" }), "Luis M...");
  assert.equal(maskedPersonName({ fullName: "María Fernanda Ortiz Vega" }), "María V...");
  assert.equal(maskedPersonName({ fullName: "Luis Morales", firstNames: null, lastNames: null }), "Luis M...");
});

test("nunca deja ver más que la primera letra del apellido", () => {
  for (const [first, last] of [
    ["Luis", "Morales"],
    ["María Fernanda", "Ortiz Vega"],
    ["José", "de la Torre"],
  ] as const) {
    const masked = maskedPersonName({ fullName: joinFullName(first, last), firstNames: first, lastNames: last });
    for (const word of last.split(" ")) {
      assert.ok(!masked.includes(word), `«${masked}» no debe contener «${word}»`);
    }
    assert.ok(masked.endsWith("..."));
  }
});

test("si el nombre a mostrar no coincide con el de la cuenta, no se usa el apellido de la cuenta", () => {
  // Una solicitud antigua con otro nombre escrito a mano.
  assert.equal(
    maskedPersonName({ fullName: "Pedro Gómez", firstNames: "Luis", lastNames: "Morales" }),
    "Pedro G...",
  );
});

test("compara sin distinguir mayúsculas ni espacios de más", () => {
  assert.equal(
    maskedPersonName({ fullName: "luis   MORALES", firstNames: "Luis", lastNames: "Morales" }),
    "Luis M...",
  );
});

test("separar una cuenta anterior propone una división que la persona revisa", () => {
  assert.deepEqual(splitLegacyName("Luis"), { firstNames: "Luis", lastNames: "" });
  assert.deepEqual(splitLegacyName("Luis Morales"), { firstNames: "Luis", lastNames: "Morales" });
  assert.deepEqual(splitLegacyName("Ana María Pérez"), { firstNames: "Ana", lastNames: "María Pérez" });
  assert.deepEqual(splitLegacyName("María Fernanda Ortiz Vega"), {
    firstNames: "María Fernanda",
    lastNames: "Ortiz Vega",
  });
  assert.deepEqual(splitLegacyName(""), { firstNames: "", lastNames: "" });
});
