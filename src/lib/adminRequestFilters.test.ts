// El lector de filtros de la lista de solicitudes del administrador (puro).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAdminRequestFilters } from "./adminRequestFilters";

test("sin parámetros no hay filtros y se ordena por más recientes", () => {
  assert.deepEqual(parseAdminRequestFilters({}), {
    status: undefined,
    operationType: undefined,
    propertyType: undefined,
    ciudad: undefined,
    sector: undefined,
    bedrooms: undefined,
    search: undefined,
    sort: "recientes",
  });
});

test("un «Todos» llega como cadena vacía y se ignora (era lo que rompía la página)", () => {
  const f = parseAdminRequestFilters({
    search: "quito",
    status: "",
    operationType: "",
    propertyType: "",
    ciudad: "",
    sector: "",
    bedrooms: "",
    sort: "recientes",
  });
  assert.equal(f.search, "quito");
  assert.equal(f.status, undefined);
  assert.equal(f.operationType, undefined);
  assert.equal(f.propertyType, undefined);
  assert.equal(f.ciudad, undefined);
  assert.equal(f.bedrooms, undefined);
});

test("los valores válidos pasan", () => {
  const f = parseAdminRequestFilters({
    status: "EN_PROCESO",
    operationType: "ALQUILAR",
    propertyType: "LOCAL_COMERCIAL",
    ciudad: " Quito ",
    sector: "Cumbayá",
    bedrooms: "3",
    sort: "antiguas",
  });
  assert.deepEqual(f, {
    status: "EN_PROCESO",
    operationType: "ALQUILAR",
    propertyType: "LOCAL_COMERCIAL",
    ciudad: "Quito",
    sector: "Cumbayá",
    bedrooms: 3,
    search: undefined,
    sort: "antiguas",
  });
});

test("los valores inventados o raros se ignoran, sin lanzar errores", () => {
  const f = parseAdminRequestFilters({
    status: "NO_EXISTE",
    operationType: "constructor",
    propertyType: "__proto__",
    bedrooms: "abc",
    sort: "x",
  });
  assert.equal(f.status, undefined);
  assert.equal(f.operationType, undefined);
  assert.equal(f.propertyType, undefined);
  assert.equal(f.bedrooms, undefined);
  assert.equal(f.sort, "recientes");
  assert.equal(parseAdminRequestFilters({ bedrooms: "-1" }).bedrooms, undefined);
  assert.equal(parseAdminRequestFilters({ bedrooms: "100" }).bedrooms, undefined);
  assert.equal(parseAdminRequestFilters({ bedrooms: "0" }).bedrooms, 0);
});

test("un parámetro repetido toma el primero y el texto largo se recorta", () => {
  assert.equal(parseAdminRequestFilters({ status: ["PAUSADA", "CERRADA"] }).status, "PAUSADA");
  assert.equal(parseAdminRequestFilters({ search: "x".repeat(500) }).search?.length, 100);
  assert.equal(parseAdminRequestFilters({ search: "   " }).search, undefined);
});
