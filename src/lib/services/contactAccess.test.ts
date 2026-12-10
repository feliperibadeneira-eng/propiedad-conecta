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

// ---------- Nombre del comprador mientras el contacto está oculto ----------

function purchaseOf(
  name: string,
  buyerNames: { firstNames: string | null; lastNames: string | null } | null,
  overrides: Record<string, unknown> = {},
) {
  const base = purchase();
  return {
    ...base,
    request: { ...base.request, contactName: name, ...(buyerNames ? { buyer: { user: buyerNames } } : {}) },
    ...overrides,
  };
}

test("sin el contacto, el agente ve los nombres y la inicial del apellido", () => {
  const gated = withAgentContactGate(purchaseOf("Luis Morales", { firstNames: "Luis", lastNames: "Morales" }));
  assert.equal(gated.request.contactName, "Luis M...");
  assert.ok(!JSON.stringify(gated).includes("Morales"), "el apellido no sale por ninguna parte de la respuesta");
});

test("nombres compuestos: todos los nombres y la inicial del primer apellido", () => {
  const gated = withAgentContactGate(
    purchaseOf("María Fernanda Ortiz Vega", { firstNames: "María Fernanda", lastNames: "Ortiz Vega" }),
  );
  assert.equal(gated.request.contactName, "María Fernanda O...");
  assert.ok(!JSON.stringify(gated).includes("Ortiz") && !JSON.stringify(gated).includes("Vega"));
});

test("cuenta anterior sin nombres separados: primera palabra e inicial de la última", () => {
  assert.equal(withAgentContactGate(purchaseOf("Luis Morales", null)).request.contactName, "Luis M...");
  assert.equal(
    withAgentContactGate(purchaseOf("Luis Morales", { firstNames: null, lastNames: null })).request.contactName,
    "Luis M...",
  );
});

test("un nombre de una sola palabra queda tal cual", () => {
  assert.equal(withAgentContactGate(purchaseOf("Ana", { firstNames: "Ana", lastNames: "X" })).request.contactName, "Ana");
});

test("con el contacto revelado, el agente ve el nombre completo", () => {
  const gated = withAgentContactGate(
    purchaseOf(
      "Luis Morales",
      { firstNames: "Luis", lastNames: "Morales" },
      { contactReveals: [{ direction: "BUYER_TO_AGENT", method: "PHONE" }] },
    ),
  );
  assert.equal(gated.contact.visible, true);
  assert.equal(gated.request.contactName, "Luis Morales");
});

test("una revelación en sentido contrario (del agente al comprador) no descubre el nombre", () => {
  const gated = withAgentContactGate(
    purchaseOf(
      "Luis Morales",
      { firstNames: "Luis", lastNames: "Morales" },
      { contactReveals: [{ direction: "AGENT_TO_BUYER", method: "PHONE" }] },
    ),
  );
  assert.equal(gated.request.contactName, "Luis M...");
});

test("las compras anteriores a la regla conservan el nombre completo", () => {
  const gated = withAgentContactGate(
    purchaseOf("Luis Morales", { firstNames: "Luis", lastNames: "Morales" }, {
      purchasedAt: new Date(BUYER_CONTACT_REVEAL_FROM.getTime() - 60_000),
    }),
  );
  assert.equal(gated.contact.visible, true);
  assert.equal(gated.request.contactName, "Luis Morales");
});

test("la cuenta del comprador (nombres y apellidos) nunca sale en la respuesta", () => {
  for (const reveals of [[], [{ direction: "BUYER_TO_AGENT", method: "PHONE" as const }]]) {
    const gated = withAgentContactGate(
      purchaseOf("Luis Morales", { firstNames: "Luis", lastNames: "Morales" }, { contactReveals: reveals }),
    );
    assert.ok(!("buyer" in gated.request), "la relación con la cuenta se quita");
    assert.ok(!JSON.stringify(gated).includes("lastNames"));
  }
});
