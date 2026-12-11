// El código de una solicitud: cómo se forma y cómo se lee lo que alguien escribe o pega.
import { test } from "node:test";
import assert from "node:assert/strict";
import { requestCode, parseRequestCode, REQUEST_CODE_LENGTH } from "./requestCode";

const ID = "a0c84289-ac45-48cf-a1f6-ffaf05550d3c";

test("el código son los primeros 8 caracteres del id, en mayúsculas", () => {
  assert.equal(REQUEST_CODE_LENGTH, 8);
  assert.equal(requestCode(ID), "A0C84289");
});

test("lee el código con o sin «#», con o sin la palabra «Solicitud», en mayúsculas o minúsculas", () => {
  for (const input of [
    "A0C84289",
    "a0c84289",
    "#A0C84289",
    "# a0c84289",
    "  A0C84289  ",
    "Solicitud #A0C84289",
    "SOLICITUD A0C84289",
    "solicitud#a0c84289",
  ]) {
    assert.equal(parseRequestCode(input), "a0c84289", input);
  }
});

test("también acepta el id completo y se queda con el comienzo", () => {
  assert.equal(parseRequestCode(ID), "a0c84289");
  assert.equal(parseRequestCode(ID.toUpperCase()), "a0c84289");
});

test("lo que no tiene forma de código no se acepta", () => {
  for (const input of [
    "",
    "   ",
    null,
    undefined,
    "A0C8428", // 7
    "A0C842890", // 9
    "A0C8428G", // letra fuera de hexadecimal
    "hola",
  ]) {
    assert.equal(parseRequestCode(input as string | null | undefined), null, String(input));
  }
});

test("un espacio en medio, por ejemplo al copiar de un mensaje, no impide leerlo", () => {
  assert.equal(parseRequestCode("A0C8 4289"), "a0c84289");
});

test("un «LEAD #…» no se toma por código de solicitud: es el código de otra cosa", () => {
  assert.equal(parseRequestCode("LEAD #A0C84289"), null);
  assert.equal(parseRequestCode("Lead A0C84289"), null);
});

test("no se deja engañar por caracteres de comodín de búsqueda", () => {
  assert.equal(parseRequestCode("a0c8%289"), null);
  assert.equal(parseRequestCode("a0c8_289"), null);
});
