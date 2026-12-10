// Candados del mensaje sugerido del chat y del motivo de devolución visible para el agente.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (relative: string) => readFileSync(path.resolve(import.meta.dirname, "..", relative), "utf8");

const CHAT = "app/dashboard/agent/leads/purchased/[id]/ChatPanel.tsx";
const LEAD_PAGE = "app/dashboard/agent/leads/purchased/[id]/page.tsx";

test("la barra del chat del agente es una caja que crece: Enter envía y Shift+Enter hace salto de línea", () => {
  const chat = read(CHAT);
  assert.match(chat, /<textarea/);
  assert.match(chat, /e\.key === "Enter" && !e\.shiftKey/);
  assert.match(chat, /formRef\.current\?\.requestSubmit\(\)/);
  assert.match(chat, /isComposing/, "no envía mientras se compone un acento");
  assert.doesNotMatch(chat, /<input\s+name="body"/);
});

test("el saludo sugerido solo llega con la conversación vacía y el chat abierto", () => {
  const page = read(LEAD_PAGE);
  assert.match(page, /initialMessages !== null && initialMessages\.length === 0 && !chatClosed/);
  assert.match(page, /suggestedMessage=\{suggestedMessage\}/);
});

test("el saludo no se envía solo y, si el agente lo borra, no vuelve a aparecer en ese lead", () => {
  const chat = read(CHAT);
  // Solo se escribe en la caja: ninguna llamada de envío usa la sugerencia directamente.
  assert.doesNotMatch(chat, /requestSubmit\(\)[^;]*suggestedMessage/);
  assert.match(chat, /dismissSuggestion\(suggestionKey\)/);
  assert.match(chat, /if \(e\.target\.value\.trim\(\) === ""\) dismissSuggestion/);
});

test("el agente ve la respuesta de administración en la ficha y en «Mis leads»", () => {
  assert.match(read(LEAD_PAGE), /<RefundDecisionNote/);
  const list = read("app/dashboard/agent/leads/purchased/page.tsx");
  assert.match(list, /p\.status !== "REFUND_REQUESTED" && p\.refundRequests\[0\]/);
  assert.match(list, /<RefundDecisionNote/);
});

test("la nota no muestra nada mientras la devolución está pendiente", () => {
  const note = read("components/RefundDecisionNote.tsx");
  assert.match(note, /if \(status === "PENDING"\) return null/);
  assert.match(note, /Respuesta de administración/);
});

test("el administrador sabe que el agente leerá el motivo de su decisión", () => {
  const page = read("app/admin/devoluciones/page.tsx");
  assert.match(page, /El agente verá el motivo de tu decisión/);
  assert.equal(page.split("(lo verá el agente)").length - 1, 2, "los dos formularios lo avisan");
});
