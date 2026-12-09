// Reglas puras de «Ver contacto»: no tocan ninguna base de datos.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUYER_CONTACT_REVEAL_FROM,
  buyerContactMethods,
  buyerContactRevealRequired,
  withAgentContactGate,
} from "./contactAccess";

const PHONE = "0991234567";
const EMAIL = "comprador@example.com";

function purchase(overrides: Record<string, unknown> = {}) {
  return {
    id: "lp-1",
    status: "PURCHASED" as const,
    purchasedAt: new Date(BUYER_CONTACT_REVEAL_FROM.getTime() + 60_000),
    request: {
      id: "req-1",
      contactName: "Ana",
      contactPhone: PHONE,
      contactEmail: EMAIL as string | null,
      contactPreference: "WHATSAPP",
    },
    contactReveals: [] as { direction: string; method: "PHONE" | "EMAIL" | "WHATSAPP" | "OTHER" }[],
    ...overrides,
  };
}

test("el contacto se exige desde el instante de activación, no antes", () => {
  const from = BUYER_CONTACT_REVEAL_FROM.getTime();
  assert.equal(buyerContactRevealRequired(new Date(from - 1)), false);
  assert.equal(buyerContactRevealRequired(new Date(from)), true);
  assert.equal(buyerContactRevealRequired(new Date(from + 1)), true);
});

test("los medios registrados son teléfono y, solo si existe, correo", () => {
  assert.deepEqual(buyerContactMethods({ contactEmail: EMAIL }), ["PHONE", "EMAIL"]);
  assert.deepEqual(buyerContactMethods({ contactEmail: null }), ["PHONE"]);
});

test("compra nueva sin revelar: el contacto no sale por ninguna parte de la respuesta", () => {
  const gated = withAgentContactGate(purchase());
  assert.deepEqual(gated.contact, { visible: false, canReveal: true });
  const json = JSON.stringify(gated);
  assert.ok(!json.includes(PHONE), "no debe aparecer el teléfono");
  assert.ok(!json.includes(EMAIL), "no debe aparecer el correo");
});

test("el teléfono y el correo se quitan siempre de `request`, también al estar visibles", () => {
  const visible = withAgentContactGate(
    purchase({ contactReveals: [{ direction: "BUYER_TO_AGENT", method: "PHONE" }] }),
  );
  assert.equal(visible.contact.visible, true);
  assert.ok(!("contactPhone" in visible.request));
  assert.ok(!("contactEmail" in visible.request));
  assert.ok(!("contactReveals" in visible));
});

test("se conserva el resto de la compra (nombre, preferencia, estado)", () => {
  const gated = withAgentContactGate(purchase());
  assert.equal(gated.request.contactName, "Ana");
  assert.equal(gated.request.contactPreference, "WHATSAPP");
  assert.equal(gated.status, "PURCHASED");
  assert.equal(gated.id, "lp-1");
});

test("tras revelar, el contacto sale solo por `contact`", () => {
  const gated = withAgentContactGate(
    purchase({ contactReveals: [{ direction: "BUYER_TO_AGENT", method: "PHONE" }] }),
  );
  assert.deepEqual(gated.contact, { visible: true, phone: PHONE, email: EMAIL });
});

test("revelar el contacto del agente al comprador no revela el del comprador", () => {
  const gated = withAgentContactGate(
    purchase({ contactReveals: [{ direction: "AGENT_TO_BUYER", method: "PHONE" }] }),
  );
  assert.equal(gated.contact.visible, false);
});

test("compra anterior a la activación: se ve como siempre, sin pedirlo", () => {
  const gated = withAgentContactGate(
    purchase({ purchasedAt: new Date(BUYER_CONTACT_REVEAL_FROM.getTime() - 1) }),
  );
  assert.deepEqual(gated.contact, { visible: true, phone: PHONE, email: EMAIL });
});

test("solo se puede pedir el contacto en estados activos", () => {
  for (const status of ["PURCHASED", "CONTACTED", "RESPONDED", "APPOINTMENT_SCHEDULED"] as const) {
    assert.deepEqual(withAgentContactGate(purchase({ status })).contact, {
      visible: false,
      canReveal: true,
    });
  }
  for (const status of ["REFUND_REQUESTED", "REFUNDED", "RELEASED", "CLOSED"] as const) {
    assert.deepEqual(withAgentContactGate(purchase({ status })).contact, {
      visible: false,
      canReveal: false,
    });
  }
});

test("sin correo, `contact.email` es null", () => {
  const gated = withAgentContactGate(
    purchase({
      request: {
        id: "req-1",
        contactName: "Ana",
        contactPhone: PHONE,
        contactEmail: null,
        contactPreference: "LLAMADA",
      },
      contactReveals: [{ direction: "BUYER_TO_AGENT", method: "PHONE" }],
    }),
  );
  assert.deepEqual(gated.contact, { visible: true, phone: PHONE, email: null });
});
