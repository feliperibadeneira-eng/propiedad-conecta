// Los filtros del marketplace de los agentes: solo valores válidos, nunca rompen la página.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAgentLeadQuery } from "./agentLeadFilters";

test("sin nada en la dirección: sin filtros, orden por recientes y sin error de código", () => {
  const q = parseAgentLeadQuery({});
  assert.deepEqual(q.filters, {
    operationType: undefined,
    propertyType: undefined,
    ciudad: undefined,
    sector: undefined,
    priceMin: undefined,
    priceMax: undefined,
    bedrooms: undefined,
    code: undefined,
  });
  assert.equal(q.sort, "recientes");
  assert.equal(q.invalidCode, false);
});

test("valores válidos pasan", () => {
  const q = parseAgentLeadQuery({
    operationType: "COMPRAR",
    propertyType: "CASA",
    ciudad: " Quito ",
    sector: "Cumbayá",
    priceMin: "100000",
    priceMax: "250000.50",
    bedrooms: "3",
    sort: "compatibilidad",
  });
  assert.equal(q.filters.operationType, "COMPRAR");
  assert.equal(q.filters.propertyType, "CASA");
  assert.equal(q.filters.ciudad, "Quito");
  assert.equal(q.filters.sector, "Cumbayá");
  assert.equal(q.filters.priceMin, 100000);
  assert.equal(q.filters.priceMax, 250000.5);
  assert.equal(q.filters.bedrooms, 3);
  assert.equal(q.sort, "compatibilidad");
});

test("valores inventados o vacíos se ignoran en lugar de llegar a la base de datos", () => {
  const q = parseAgentLeadQuery({
    operationType: "xyz",
    propertyType: "",
    ciudad: "   ",
    priceMin: "abc",
    priceMax: "-5",
    bedrooms: "NaN",
    sort: "inventado",
  });
  assert.equal(q.filters.operationType, undefined);
  assert.equal(q.filters.propertyType, undefined);
  assert.equal(q.filters.ciudad, undefined);
  assert.equal(q.filters.priceMin, undefined);
  assert.equal(q.filters.priceMax, undefined);
  assert.equal(q.filters.bedrooms, undefined);
  assert.equal(q.sort, "recientes");
});

test("nombres heredados de los objetos (constructor, toString...) no cuentan como valores válidos", () => {
  const q = parseAgentLeadQuery({ operationType: "constructor", propertyType: "toString", sort: "hasOwnProperty" });
  assert.equal(q.filters.operationType, undefined);
  assert.equal(q.filters.propertyType, undefined);
  assert.equal(q.sort, "recientes");
});

test("números enormes o con demasiados decimales no pasan", () => {
  const q = parseAgentLeadQuery({ priceMax: "99999999999999999999", priceMin: "1.234" });
  assert.equal(q.filters.priceMax, undefined);
  assert.equal(q.filters.priceMin, undefined);
});

test("un texto larguísimo se recorta", () => {
  const q = parseAgentLeadQuery({ ciudad: "a".repeat(500) });
  assert.equal(q.filters.ciudad?.length, 100);
});

test("el código se valida: bien escrito se usa, mal escrito se avisa", () => {
  const good = parseAgentLeadQuery({ codigo: "#A0C84289" });
  assert.equal(good.filters.code, "a0c84289");
  assert.equal(good.codeText, "#A0C84289");
  assert.equal(good.invalidCode, false);

  const bad = parseAgentLeadQuery({ codigo: "hola" });
  assert.equal(bad.filters.code, undefined);
  assert.equal(bad.codeText, "hola");
  assert.equal(bad.invalidCode, true);

  // Vacío no es un error: simplemente no se busca por código.
  const empty = parseAgentLeadQuery({ codigo: "  " });
  assert.equal(empty.invalidCode, false);
  assert.equal(empty.codeText, undefined);
});

test("si un valor llega repetido, se usa el primero", () => {
  const q = parseAgentLeadQuery({ operationType: ["ALQUILAR", "COMPRAR"] });
  assert.equal(q.filters.operationType, "ALQUILAR");
});
