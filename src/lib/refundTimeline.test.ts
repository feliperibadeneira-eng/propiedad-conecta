import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCaseTimeline, formatElapsed, type CaseTimelineInput } from "./refundTimeline";

const T0 = new Date("2026-12-01T14:00:00Z");
const at = (hours: number) => new Date(T0.getTime() + hours * 3600 * 1000);

function input(overrides: Partial<CaseTimelineInput> = {}): CaseTimelineInput {
  return {
    purchasedAt: T0,
    contactVisibleFromPurchase: false,
    contactedAt: null,
    refundRequestedAt: at(60),
    refundCategory: "NO_RESPONSE",
    agentMessages: { count: 0, first: null, firstReadByBuyer: null },
    buyerMessages: { count: 0, first: null },
    reveals: [],
    ...overrides,
  };
}

test("formatElapsed: minutos, horas, días", () => {
  assert.equal(formatElapsed(20_000), "menos de 1 minuto");
  assert.equal(formatElapsed(5 * 60_000), "5 min");
  assert.equal(formatElapsed(5 * 3600_000), "5 h");
  assert.equal(formatElapsed((5 * 60 + 12) * 60_000), "5 h 12 min");
  assert.equal(formatElapsed(47 * 3600_000 + 59 * 60_000), "47 h 59 min");
  assert.equal(formatElapsed(50 * 3600_000), "50 h");
  assert.equal(formatElapsed(71 * 3600_000 + 59 * 60_000), "71 h 59 min");
  assert.equal(formatElapsed(72 * 3600_000), "3 días");
  assert.equal(formatElapsed(80 * 3600_000), "3 días 8 h");
});

test("sin chat ni contacto: solo compra y solicitud, y se dice que el agente no escribió", () => {
  const t = buildCaseTimeline(input());
  assert.deepEqual(t.events.map((e) => e.key), ["purchased", "refund-requested"]);
  assert.ok(t.findings.includes("El agente no escribió nunca en el chat."));
  assert.ok(t.findings.includes("El comprador no escribió ningún mensaje."));
  assert.ok(t.findings.includes("El agente no vio el contacto del comprador."));
});

test("caso completo: orden de los hechos y frases con los tiempos", () => {
  const t = buildCaseTimeline(
    input({
      contactedAt: at(2),
      agentMessages: { count: 3, first: at(1), firstReadByBuyer: at(5) },
      buyerMessages: { count: 2, first: at(6) },
      reveals: [
        { direction: "BUYER_TO_AGENT", method: "PHONE", revealedAt: at(50) },
        { direction: "BUYER_TO_AGENT", method: "EMAIL", revealedAt: at(50) },
        { direction: "AGENT_TO_BUYER", method: "WHATSAPP", revealedAt: at(52) },
      ],
    }),
  );
  assert.deepEqual(
    t.events.map((e) => e.key),
    [
      "purchased",
      "agent-first-message",
      "contacted-mark",
      "buyer-first-read",
      "buyer-first-message",
      "agent-saw-contact",
      "agent-shared-own-contact",
      "refund-requested",
    ],
  );
  assert.ok(t.events.find((e) => e.key === "agent-saw-contact")?.label.includes("Teléfono, Correo"));
  assert.ok(t.findings.includes("Pasaron 59 h entre el primer mensaje del agente y la solicitud de devolución."));
  assert.ok(t.findings.some((f) => f.startsWith("El comprador escribió su primer mensaje 5 h después") && f.includes("2 mensajes")));
  assert.ok(t.findings.includes("El comprador abrió la conversación 4 h después del primer mensaje del agente."));
  assert.ok(
    t.findings.some((f) => f.includes("El agente vio el contacto del comprador") && f.includes("49 h después de su primer mensaje") && f.includes("el comprador ya había escrito")),
  );
  assert.ok(t.findings.some((f) => f.startsWith("El agente compartió su propio contacto")));
});

test("el agente vio el contacto antes de escribir, o sin que el comprador hubiera escrito", () => {
  const before = buildCaseTimeline(
    input({
      agentMessages: { count: 1, first: at(10), firstReadByBuyer: null },
      reveals: [{ direction: "BUYER_TO_AGENT", method: "PHONE", revealedAt: at(2) }],
    }),
  );
  assert.ok(before.findings.some((f) => f.includes("antes de escribir en el chat") && f.includes("todavía no había escrito")));
  assert.ok(before.findings.includes("El comprador no abrió la conversación: ningún mensaje del agente figura como leído."));

  const never = buildCaseTimeline(
    input({ reveals: [{ direction: "BUYER_TO_AGENT", method: "PHONE", revealedAt: at(2) }] }),
  );
  assert.ok(never.findings.some((f) => f.includes("sin haber escrito nunca en el chat")));
});

test("el comprador escribió antes que el agente, o el agente nunca escribió", () => {
  const first = buildCaseTimeline(
    input({
      agentMessages: { count: 1, first: at(5), firstReadByBuyer: at(6) },
      buyerMessages: { count: 1, first: at(3) },
    }),
  );
  assert.ok(first.findings.includes("El comprador escribió antes que el agente (1 mensaje en total)."));

  const onlyBuyer = buildCaseTimeline(input({ buyerMessages: { count: 4, first: at(3) } }));
  assert.ok(onlyBuyer.findings.includes("El comprador escribió 4 mensajes y el agente ninguno."));
});

test("compra anterior a «Ver contacto»: se avisa que no hay registro de cuándo lo vio", () => {
  const t = buildCaseTimeline(input({ contactVisibleFromPurchase: true }));
  assert.ok(t.findings.some((f) => f.includes("anterior a «Ver contacto»") && f.includes("no queda registro")));
  assert.ok(!t.findings.includes("El agente no vio el contacto del comprador."), "no se afirma algo que no se puede saber");
});

test("empate de fechas: se respeta un orden fijo", () => {
  const t = buildCaseTimeline(
    input({
      contactedAt: at(1),
      agentMessages: { count: 1, first: at(1), firstReadByBuyer: null },
    }),
  );
  const keys = t.events.map((e) => e.key);
  assert.ok(keys.indexOf("contacted-mark") < keys.indexOf("agent-first-message"));
});
