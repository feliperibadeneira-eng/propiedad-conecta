import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDateTime } from "./format";

// El servidor (Vercel) corre en UTC; la hora que se muestra debe ser la de
// Ecuador (UTC-5, sin horario de verano) sin depender de la zona del proceso.
test("formatDateTime muestra la hora de Ecuador, no la del servidor", () => {
  // 04:41 UTC del 9 de diciembre = 23:41 del 8 de diciembre en Ecuador.
  assert.equal(formatDateTime(new Date("2026-12-09T04:41:00Z")), "08 dic 2026, 23:41");
});

test("formatDateTime usa 24 horas y cuenta bien el cambio de día", () => {
  assert.equal(formatDateTime(new Date("2026-06-15T05:00:00Z")), "15 jun 2026, 00:00");
  assert.equal(formatDateTime(new Date("2026-06-15T04:59:00Z")), "14 jun 2026, 23:59");
  assert.equal(formatDateTime(new Date("2026-06-15T17:05:00Z")), "15 jun 2026, 12:05");
});
