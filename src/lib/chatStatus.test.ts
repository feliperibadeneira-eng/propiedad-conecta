// Cuándo el chat de un lead acepta mensajes (sin base de datos).
//
// Dos cosas se comprueban aquí:
//  1. La regla, estado por estado. Si alguien agrega un estado nuevo al lead,
//     esta prueba falla hasta que se decida a propósito si cierra el chat.
//  2. Que los dos paneles del navegador sigan mostrando el aviso en vez de la
//     caja de escritura. El servidor es quien rechaza el envío; esto protege que
//     la pantalla no vuelva a ofrecer escribir en un chat cerrado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { LeadPurchaseStatus } from "@/generated/prisma/enums";
import { chatClosedReason, CHAT_CLOSED_TEXT } from "./chatStatus";

const ABIERTOS: LeadPurchaseStatus[] = [
  "PURCHASED",
  "CONTACTED",
  "RESPONDED",
  "NO_CONTACT",
  "NO_MATCH",
  "APPOINTMENT_SCHEDULED",
];

test("el chat está abierto solo mientras el lead está activo y sin devolución pendiente", () => {
  for (const status of ABIERTOS) {
    assert.equal(chatClosedReason(status), null, `${status} debe dejar escribir`);
  }
});

test("con una devolución solicitada el chat se cierra, y así se explica", () => {
  assert.equal(chatClosedReason("REFUND_REQUESTED"), "REFUND_PENDING");
  assert.match(CHAT_CLOSED_TEXT.REFUND_PENDING, /solicitud de devolución/);
  assert.match(CHAT_CLOSED_TEXT.REFUND_PENDING, /se vuelve a abrir/, "avisa que se reabre si se rechaza");
});

test("un lead devuelto, liberado o reasignado cierra el chat", () => {
  for (const status of ["REFUNDED", "RELEASED", "REACTIVATED", "CLOSED"] as const) {
    assert.equal(chatClosedReason(status), "LEAD_ENDED", status);
  }
});

test("todos los estados del lead están decididos (abierto o cerrado)", () => {
  const todos = Object.values(LeadPurchaseStatus);
  const cerrados = todos.filter((s) => chatClosedReason(s) !== null);
  assert.equal(
    ABIERTOS.length + cerrados.length,
    todos.length,
    "un estado nuevo del lead tiene que decidir si deja escribir",
  );
});

test("los textos del aviso están en español neutro (sin voseo)", () => {
  for (const text of Object.values(CHAT_CLOSED_TEXT)) {
    assert.doesNotMatch(text, /\b(podés|tenés|escribí|enviá|leé)\b/i);
  }
});

const read = (relative: string) => readFileSync(path.resolve(import.meta.dirname, "..", relative), "utf8");

test("el panel del agente y el del comprador cambian la caja de escritura por el aviso", () => {
  for (const file of [
    "app/dashboard/agent/leads/purchased/[id]/ChatPanel.tsx",
    "app/dashboard/buyer/solicitudes/[id]/ConversationPanel.tsx",
  ]) {
    const text = read(file);
    assert.match(text, /<ChatClosedNotice/, `${file} muestra el aviso`);
    assert.match(text, /setClosed\(result\.chatClosed\)/, `${file} se actualiza con el sondeo`);
  }
});

test("la ficha del agente y la lista del comprador le dicen a su panel si el chat está cerrado", () => {
  assert.match(read("app/dashboard/agent/leads/purchased/[id]/page.tsx"), /chatClosed=\{chatClosed\}/);
  assert.match(
    read("app/dashboard/buyer/solicitudes/[id]/AgentConnectionsList.tsx"),
    /chatClosed=\{chatClosedReason\(c\.status\)\}/,
  );
});

test("con el chat cerrado la ficha del agente no ofrece «Enviar» propiedades", () => {
  const page = read("app/dashboard/agent/leads/purchased/[id]/page.tsx");
  const chatClosedBranch = page.indexOf(") : chatClosed ? (");
  const shareButton = page.indexOf("<SharePropertyButton");
  assert.ok(chatClosedBranch !== -1, "hay una rama para el chat cerrado");
  assert.ok(chatClosedBranch < shareButton, "la rama del chat cerrado va antes del botón «Enviar»");
});
