// Tests de las reglas críticas del sistema de créditos (sección 12).
// Corren contra la base de datos real de desarrollo (la misma que usa
// `npm run dev`), igual que el seed — no hay mocks. Cada test crea sus
// propios datos con un prefijo único y los limpia al final.
import "dotenv/config";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db";
import { hashPassword } from "../password";
import {
  purchaseWithCredits,
  confirmPaymentById,
  PurchaseError,
  computeContactProtectionDeadline,
  isContactAccessible,
  releaseLead,
  markAppointmentScheduled,
  markBuyerOutcome,
  reactivateLeadPurchase,
  revealOwnContact,
  revealBuyerContact,
  requestContactRelease,
  approveContactReleaseRequest,
  rejectContactReleaseRequest,
  cancelContactReleaseRequest,
  getRevealedContactMethods,
  requestRefund,
  approveRefund,
  rejectRefund,
  isEligibleForRefundCategory,
  isAuditComplete,
  updateRefundAuditChecklist,
  completeRefundAudit,
  type RefundAuditChecklist,
} from "./purchase";
import { getPurchasedLeadDetail, getPurchasedLeadsForAgent } from "./leads";
import { BUYER_CONTACT_NOTICE_VERSION, BUYER_CONTACT_REVEAL_FROM } from "./contactAccess";
import { getUnlockCost } from "./credits";
import { createProperty } from "./properties";
import { createRequestSchema } from "../validators/request";
import { requestRefundSchema, decisionReasonSchema } from "../validators/refund";
import { getContactProtectionHours, getRefundEligibleHours } from "../settings";
import { formatDateTime } from "../format";
import { recordStatusChange } from "./requests";
import { logAudit } from "./audit";

const RUN_ID = Date.now().toString(36);
const createdUserIds: string[] = [];
const createdRequestIds: string[] = [];

async function makeAgent(credits: number) {
  const user = await prisma.user.create({
    data: {
      email: `test-agent-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Agente de prueba",
      phone: "0990000000",
      role: "AGENT",
    },
  });
  createdUserIds.push(user.id);
  const profile = await prisma.agentProfile.create({
    data: { userId: user.id, creditsBalance: credits },
  });
  if (credits > 0) {
    await prisma.creditLedgerEntry.create({
      data: {
        agentId: profile.id,
        amount: credits,
        balanceAfter: credits,
        reason: "STARTING_BALANCE",
      },
    });
  }
  return { user, profile };
}

async function makeBuyerRequest(operationType: "COMPRAR" | "ALQUILAR") {
  const user = await prisma.user.create({
    data: {
      email: `test-buyer-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Comprador de prueba",
      phone: "0991111111",
      role: "BUYER",
    },
  });
  createdUserIds.push(user.id);
  const buyerProfile = await prisma.buyerProfile.create({
    data: { userId: user.id, contactConsent: true },
  });
  const request = await prisma.propertyRequest.create({
    data: {
      buyerId: buyerProfile.id,
      operationType,
      propertyType: "DEPARTAMENTO",
      provincia: "Pichincha",
      ciudad: "Quito",
      priceMin: 100000,
      priceMax: 150000,
      contactName: user.name,
      contactPhone: user.phone!,
      contactEmail: user.email,
      contactPreference: "WHATSAPP",
      dataSharingConsent: true,
      maxAgents: 3,
      leadPrice: 15,
    },
  });
  return { user, buyerProfile, request };
}

async function makeProperty(
  agentProfileId: string,
  overrides: Partial<Parameters<typeof createProperty>[1]> = {},
) {
  return createProperty(agentProfileId, {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    title: "Propiedad de prueba (origen de unlock)",
    price: 120000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 90,
    ...overrides,
  });
}

let richAgent: Awaited<ReturnType<typeof makeAgent>>;
let poorAgent: Awaited<ReturnType<typeof makeAgent>>;
let secondAgent: Awaited<ReturnType<typeof makeAgent>>;
let compraRequest: Awaited<ReturnType<typeof makeBuyerRequest>>;
let alquilerRequest: Awaited<ReturnType<typeof makeBuyerRequest>>;
let ownProperty: Awaited<ReturnType<typeof makeProperty>>;
let pausedProperty: Awaited<ReturnType<typeof makeProperty>>;
let closedProperty: Awaited<ReturnType<typeof makeProperty>>;
let foreignProperty: Awaited<ReturnType<typeof makeProperty>>;

before(async () => {
  richAgent = await makeAgent(100);
  poorAgent = await makeAgent(0);
  secondAgent = await makeAgent(50);
  compraRequest = await makeBuyerRequest("COMPRAR");
  alquilerRequest = await makeBuyerRequest("ALQUILAR");

  ownProperty = await makeProperty(richAgent.profile.id, { title: "Propia disponible" });
  pausedProperty = await makeProperty(richAgent.profile.id, { title: "Propia pausada" });
  await prisma.property.update({ where: { id: pausedProperty.id }, data: { status: "PAUSADA" } });
  closedProperty = await makeProperty(richAgent.profile.id, { title: "Propia cerrada" });
  await prisma.property.update({ where: { id: closedProperty.id }, data: { status: "CERRADA" } });
  foreignProperty = await makeProperty(secondAgent.profile.id, { title: "Ajena" });
});

after(async () => {
  // RefundAudit tiene onDelete: Restrict a propósito (ver schema.prisma),
  // así que la cascada de más abajo no la alcanza — hay que borrarla
  // explícitamente primero, o el deleteMany de PropertyRequest falla.
  await prisma.refundAudit.deleteMany({
    where: {
      refundRequest: {
        leadPurchase: {
          requestId: { in: [compraRequest.request.id, alquilerRequest.request.id, ...createdRequestIds] },
        },
      },
    },
  });
  // Cascada: borrar los Users borra Profiles/Sessions/Property/etc; borrar
  // las PropertyRequest borra features/purchases/payments/exchanges/historial.
  await prisma.propertyRequest.deleteMany({
    where: {
      id: {
        in: [compraRequest.request.id, alquilerRequest.request.id, ...createdRequestIds],
      },
    },
  });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

test("un agente sin créditos no puede desbloquear un lead", async () => {
  await assert.rejects(
    () =>
      purchaseWithCredits({
        agentUserId: poorAgent.user.id,
        agentProfileId: poorAgent.profile.id,
        requestId: compraRequest.request.id,
      }),
    PurchaseError,
  );
  const detail = await getPurchasedLeadDetail(
    poorAgent.profile.id,
    compraRequest.request.id,
  );
  assert.equal(detail, null, "no debe existir un LeadPurchase para este par");
});

test("una solicitud de compra cuesta 10 créditos (valor de fábrica)", async () => {
  assert.equal(await getUnlockCost("COMPRAR"), 10);
});

test("una solicitud de alquiler cuesta 2 créditos (valor de fábrica)", async () => {
  assert.equal(await getUnlockCost("ALQUILAR"), 2);
});

test("un agente con créditos puede desbloquear y se cobra lo correcto", async () => {
  const before = await prisma.agentProfile.findUniqueOrThrow({
    where: { id: richAgent.profile.id },
  });

  const purchase = await purchaseWithCredits({
    agentUserId: richAgent.user.id,
    agentProfileId: richAgent.profile.id,
    requestId: compraRequest.request.id,
  });

  assert.equal(purchase.creditsUsed, 10);
  assert.equal(purchase.status, "PURCHASED");

  const after = await prisma.agentProfile.findUniqueOrThrow({
    where: { id: richAgent.profile.id },
  });
  assert.equal(after.creditsBalance, before.creditsBalance - 10);

  // El LeadPurchase existe, pero el contacto del comprador sigue oculto hasta
  // que el agente pulse «Ver contacto» (ver revealBuyerContact).
  const detail = await getPurchasedLeadDetail(
    richAgent.profile.id,
    compraRequest.request.id,
  );
  assert.ok(detail, "debe existir el LeadPurchase tras el desbloqueo");
  assert.equal(detail!.contact.visible, false);
  await revealBuyerContact({
    agentProfileId: richAgent.profile.id,
    agentUserId: richAgent.user.id,
    leadPurchaseId: detail!.id,
  });
  const revealed = await getPurchasedLeadDetail(
    richAgent.profile.id,
    compraRequest.request.id,
  );
  assert.ok(revealed!.contact.visible);
  assert.equal(revealed!.contact.visible && revealed!.contact.phone, compraRequest.user.phone);
});

test("no se puede cobrar dos veces la misma solicitud al mismo agente", async () => {
  // richAgent ya compró compraRequest en el test anterior.
  await assert.rejects(
    () =>
      purchaseWithCredits({
        agentUserId: richAgent.user.id,
        agentProfileId: richAgent.profile.id,
        requestId: compraRequest.request.id,
      }),
    PurchaseError,
  );
});

test("una solicitud de alquiler descuenta 2 créditos", async () => {
  const before = await prisma.agentProfile.findUniqueOrThrow({
    where: { id: richAgent.profile.id },
  });
  const purchase = await purchaseWithCredits({
    agentUserId: richAgent.user.id,
    agentProfileId: richAgent.profile.id,
    requestId: alquilerRequest.request.id,
  });
  assert.equal(purchase.creditsUsed, 2);
  const after = await prisma.agentProfile.findUniqueOrThrow({
    where: { id: richAgent.profile.id },
  });
  assert.equal(after.creditsBalance, before.creditsBalance - 2);
});

test("el saldo del agente siempre coincide con la suma de su ledger", async () => {
  const [agent, entries] = await Promise.all([
    prisma.agentProfile.findUniqueOrThrow({ where: { id: richAgent.profile.id } }),
    prisma.creditLedgerEntry.findMany({ where: { agentId: richAgent.profile.id } }),
  ]);
  const sum = entries.reduce((acc, e) => acc + e.amount, 0);
  assert.equal(agent.creditsBalance, sum);
  // Cada entrada, en orden, también debe coincidir con su propio balanceAfter.
  const sorted = [...entries].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );
  let running = 0;
  for (const e of sorted) {
    running += e.amount;
    assert.equal(e.balanceAfter, running);
  }
});

// ---------- propertyId: propiedad de origen del desbloqueo (PR #14) ----------
//
// Regla: propertyId ausente -> unlock normal, null. propertyId válido y
// propio -> se guarda (incluso si la propiedad está PAUSADA/CERRADA, ya
// que es atribución histórica, no disponibilidad actual). propertyId
// inexistente o de otro agente -> rechaza TODO el unlock, sin cobrar
// créditos ni crear nada — nunca se degrada en silencio a null.

test("unlock sin propertyId: funciona y guarda propertyId null (compatibilidad)", async () => {
  const { request } = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(request.id);

  const purchase = await purchaseWithCredits({
    agentUserId: richAgent.user.id,
    agentProfileId: richAgent.profile.id,
    requestId: request.id,
  });

  assert.equal(purchase.propertyId, null);
});

test("propertyId de una propiedad propia DISPONIBLE: funciona y lo guarda", async () => {
  const { request } = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(request.id);

  const purchase = await purchaseWithCredits({
    agentUserId: richAgent.user.id,
    agentProfileId: richAgent.profile.id,
    requestId: request.id,
    propertyId: ownProperty.id,
  });

  assert.equal(purchase.propertyId, ownProperty.id);
});

test("propertyId de otro agente: rechaza el unlock completo, sin cobrar ni crear nada", async () => {
  const { request } = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(request.id);

  const balanceBefore = await prisma.agentProfile.findUniqueOrThrow({
    where: { id: richAgent.profile.id },
  });
  const ledgerCountBefore = await prisma.creditLedgerEntry.count({
    where: { agentId: richAgent.profile.id },
  });

  await assert.rejects(
    () =>
      purchaseWithCredits({
        agentUserId: richAgent.user.id,
        agentProfileId: richAgent.profile.id,
        requestId: request.id,
        propertyId: foreignProperty.id,
      }),
    PurchaseError,
  );

  const balanceAfter = await prisma.agentProfile.findUniqueOrThrow({
    where: { id: richAgent.profile.id },
  });
  assert.equal(balanceAfter.creditsBalance, balanceBefore.creditsBalance, "no debe descontarse balance");

  const ledgerCountAfter = await prisma.creditLedgerEntry.count({
    where: { agentId: richAgent.profile.id },
  });
  assert.equal(ledgerCountAfter, ledgerCountBefore, "no debe crearse movimiento de créditos");

  const leadPurchase = await prisma.leadPurchase.findUnique({
    where: { requestId_agentId: { requestId: request.id, agentId: richAgent.profile.id } },
  });
  assert.equal(leadPurchase, null, "no debe crearse LeadPurchase");

  const exchange = await prisma.contactExchange.findFirst({ where: { requestId: request.id } });
  assert.equal(exchange, null, "no debe crearse ContactExchange");
});

test("propertyId inexistente: rechaza el unlock completo, sin cobrar ni crear nada", async () => {
  const { request } = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(request.id);

  const balanceBefore = await prisma.agentProfile.findUniqueOrThrow({
    where: { id: richAgent.profile.id },
  });
  const ledgerCountBefore = await prisma.creditLedgerEntry.count({
    where: { agentId: richAgent.profile.id },
  });

  await assert.rejects(
    () =>
      purchaseWithCredits({
        agentUserId: richAgent.user.id,
        agentProfileId: richAgent.profile.id,
        requestId: request.id,
        propertyId: "00000000-0000-0000-0000-000000000000",
      }),
    PurchaseError,
  );

  const balanceAfter = await prisma.agentProfile.findUniqueOrThrow({
    where: { id: richAgent.profile.id },
  });
  assert.equal(balanceAfter.creditsBalance, balanceBefore.creditsBalance, "no debe descontarse balance");

  const ledgerCountAfter = await prisma.creditLedgerEntry.count({
    where: { agentId: richAgent.profile.id },
  });
  assert.equal(ledgerCountAfter, ledgerCountBefore, "no debe crearse movimiento de créditos");

  const leadPurchase = await prisma.leadPurchase.findUnique({
    where: { requestId_agentId: { requestId: request.id, agentId: richAgent.profile.id } },
  });
  assert.equal(leadPurchase, null, "no debe crearse LeadPurchase");

  const exchange = await prisma.contactExchange.findFirst({ where: { requestId: request.id } });
  assert.equal(exchange, null, "no debe crearse ContactExchange");
});

test("duplicado: misma solicitud y mismo agente sigue rechazado, con o sin propertyId", async () => {
  const { request } = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(request.id);

  await purchaseWithCredits({
    agentUserId: richAgent.user.id,
    agentProfileId: richAgent.profile.id,
    requestId: request.id,
  });

  await assert.rejects(
    () =>
      purchaseWithCredits({
        agentUserId: richAgent.user.id,
        agentProfileId: richAgent.profile.id,
        requestId: request.id,
        propertyId: ownProperty.id,
      }),
    PurchaseError,
  );
});

test("propertyId de una propiedad propia PAUSADA: funciona y la guarda (atribución histórica)", async () => {
  const { request } = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(request.id);

  const purchase = await purchaseWithCredits({
    agentUserId: richAgent.user.id,
    agentProfileId: richAgent.profile.id,
    requestId: request.id,
    propertyId: pausedProperty.id,
  });

  assert.equal(purchase.propertyId, pausedProperty.id);
});

test("propertyId de una propiedad propia CERRADA: funciona y la guarda (atribución histórica)", async () => {
  const { request } = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(request.id);

  const purchase = await purchaseWithCredits({
    agentUserId: richAgent.user.id,
    agentProfileId: richAgent.profile.id,
    requestId: request.id,
    propertyId: closedProperty.id,
  });

  assert.equal(purchase.propertyId, closedProperty.id);
});

test("los campos personales opcionales pueden quedar vacíos", () => {
  const parsed = createRequestSchema.safeParse({
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    provincia: "Pichincha",
    ciudad: "Quito",
    priceMin: "100000",
    priceMax: "150000",
    contactName: "Prueba Sin Descripción",
    contactPhone: "0991234567",
    contactPreference: "WHATSAPP",
    maxAgents: "3",
    // occupation/searchReason/additionalNotes/moveInDate deliberadamente ausentes
  });
  assert.equal(parsed.success, true);
});

test("operationType ALQUILAR también es un valor válido del schema", () => {
  const parsed = createRequestSchema.safeParse({
    operationType: "ALQUILAR",
    propertyType: "DEPARTAMENTO",
    provincia: "Pichincha",
    ciudad: "Quito",
    priceMin: "100000",
    priceMax: "150000",
    contactName: "Prueba Alquiler",
    contactPhone: "0991234567",
    contactPreference: "WHATSAPP",
    maxAgents: "3",
  });
  assert.equal(parsed.success, true);
});

// El form ya no preselecciona COMPRAR (RequestForm.tsx): esta es la
// garantía real detrás de eso — si no llega operationType, el servidor
// rechaza la solicitud en vez de asumir un valor por defecto.
test("operationType sigue siendo obligatorio: sin él, el schema rechaza la solicitud", () => {
  const parsed = createRequestSchema.safeParse({
    propertyType: "DEPARTAMENTO",
    provincia: "Pichincha",
    ciudad: "Quito",
    priceMin: "100000",
    priceMax: "150000",
    contactName: "Prueba Sin Operación",
    contactPhone: "0991234567",
    contactPreference: "WHATSAPP",
    maxAgents: "3",
    // operationType deliberadamente ausente
  });
  assert.equal(parsed.success, false);
  if (!parsed.success) {
    assert.ok(
      parsed.error.issues.some(
        (issue) => issue.path[0] === "operationType",
      ),
    );
  }
});

// ---------- Protección de contacto (PR A: configuración y reglas
// fundamentales únicamente — nada bloquea el contacto todavía) ----------

test("computeContactProtectionDeadline suma las horas de protección a revealedAt", () => {
  const revealedAt = new Date("2026-01-01T00:00:00.000Z");
  const deadline = computeContactProtectionDeadline(revealedAt, 24);
  assert.equal(deadline.toISOString(), "2026-01-02T00:00:00.000Z");
});

test("computeContactProtectionDeadline con 0 horas: el plazo es el mismo instante", () => {
  const revealedAt = new Date("2026-01-01T00:00:00.000Z");
  const deadline = computeContactProtectionDeadline(revealedAt, 0);
  assert.equal(deadline.getTime(), revealedAt.getTime());
});

test("isContactAccessible: protectedUntil null (compra anterior a esta función) siempre es accesible", () => {
  assert.equal(isContactAccessible({ protectedUntil: null }), true);
});

test("isContactAccessible: todavía no llega el plazo, no es accesible", () => {
  const now = new Date("2026-01-01T12:00:00.000Z");
  const protectedUntil = new Date("2026-01-02T00:00:00.000Z");
  assert.equal(isContactAccessible({ protectedUntil }, now), false);
});

test("isContactAccessible: ya pasó el plazo, es accesible (liberación por tiempo)", () => {
  const now = new Date("2026-01-02T00:00:00.000Z");
  const protectedUntil = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(isContactAccessible({ protectedUntil }, now), true);
});

test("isContactAccessible: consentimiento explícito libera antes de tiempo, aunque el plazo no haya llegado", () => {
  const now = new Date("2026-01-01T01:00:00.000Z");
  const protectedUntil = new Date("2026-01-02T00:00:00.000Z");
  assert.equal(
    isContactAccessible({ protectedUntil, consentReleasedAt: now }, now),
    true,
  );
});

test("purchaseWithCredits guarda protectedUntil usando la configuración vigente", async () => {
  const { request } = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(request.id);
  const agent = await makeAgent(20);

  const protectionHours = await getContactProtectionHours();
  const before = new Date();
  const purchase = await purchaseWithCredits({
    agentUserId: agent.user.id,
    agentProfileId: agent.profile.id,
    requestId: request.id,
  });

  const exchange = await prisma.contactExchange.findUniqueOrThrow({
    where: { leadPurchaseId: purchase.id },
  });
  assert.ok(
    exchange.protectedUntil,
    "protectedUntil debe quedar establecido en compras nuevas",
  );
  const expected = computeContactProtectionDeadline(before, protectionHours);
  const diffMs = Math.abs(exchange.protectedUntil!.getTime() - expected.getTime());
  assert.ok(
    diffMs < 5000,
    `protectedUntil debe ser ~revealedAt + ${protectionHours}h (diff: ${diffMs}ms)`,
  );
});

test("confirmPaymentById también guarda protectedUntil (mismo cálculo que purchaseWithCredits)", async () => {
  const { request } = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(request.id);
  const agent = await makeAgent(0);

  const payment = await prisma.payment.create({
    data: {
      agentId: agent.profile.id,
      requestId: request.id,
      amount: await getUnlockCost(request.operationType),
      status: "PENDING",
    },
  });

  const protectionHours = await getContactProtectionHours();
  const before = new Date();
  const result = await confirmPaymentById(payment.id);
  assert.ok(result, "debe confirmar el pago y crear el LeadPurchase");

  const exchange = await prisma.contactExchange.findUniqueOrThrow({
    where: { leadPurchaseId: result!.id },
  });
  const expected = computeContactProtectionDeadline(before, protectionHours);
  const diffMs = Math.abs(exchange.protectedUntil!.getTime() - expected.getTime());
  assert.ok(diffMs < 5000, `protectedUntil debe ser ~revealedAt + ${protectionHours}h`);
});

// =====================================================================
// Etapa 2: protección bilateral de contactos y devoluciones (historial)
// =====================================================================

const NOTICE_V1 = "v1";

async function makeAgentWithWhatsapp(credits: number) {
  const agent = await makeAgent(credits);
  await prisma.agentProfile.update({
    where: { id: agent.profile.id },
    data: { whatsapp: "0998887777" },
  });
  return agent;
}

// Fija un ajuste de Configuración mientras corre `fn` y lo deja como estaba
// (con su fila, o sin ella) pase lo que pase.
async function withSetting(key: string, value: string, fn: () => Promise<void>) {
  const previous = await prisma.adminSetting.findUnique({ where: { key } });
  await prisma.adminSetting.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  });
  try {
    await fn();
  } finally {
    if (previous) {
      await prisma.adminSetting.update({ where: { key }, data: { value: previous.value } });
    } else {
      await prisma.adminSetting.deleteMany({ where: { key } });
    }
  }
}

async function setupPurchasedLead(agentCredits = 100) {
  const agent = await makeAgentWithWhatsapp(agentCredits);
  const buyerReq = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(buyerReq.request.id);
  const purchase = await purchaseWithCredits({
    agentUserId: agent.user.id,
    agentProfileId: agent.profile.id,
    requestId: buyerReq.request.id,
  });
  return { agent, buyerReq, purchase };
}

async function markContactedLongAgo(leadPurchaseId: string) {
  await prisma.leadPurchase.update({
    where: { id: leadPurchaseId },
    data: { status: "CONTACTED", contactedAt: new Date(Date.now() - 100 * 60 * 60 * 1000) },
  });
}

// Deja un RefundAudit completo y listo — approveRefund/rejectRefund ahora
// lo exigen (Etapa 2). requestRefund ya crea la fila atómicamente; upsert
// por si algún test llega acá con una fila legacy creada antes de ese fix.
const FULL_CHECKLIST: RefundAuditChecklist = {
  reviewedClaimInfo: true,
  reviewedOriginalRequest: true,
  reviewedConversation: true,
  reviewedOperationHistory: true,
  reviewedContactReveal: true,
  reviewedPaymentAndCredits: true,
};
async function completeAuditFor(refundRequestId: string, adminUserId: string) {
  await prisma.refundAudit.upsert({
    where: { refundRequestId },
    create: { refundRequestId },
    update: {},
  });
  await updateRefundAuditChecklist({ refundRequestId, patch: FULL_CHECKLIST });
  await completeRefundAudit({ refundRequestId, adminUserId });
}

// ---------- Camino A: revealOwnContact ----------

test("revealOwnContact: el agente revela su teléfono, queda registrado y fija externalContactRevealedAt", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await revealOwnContact({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    methods: ["PHONE"],
    noticeVersion: NOTICE_V1,
  });
  const methods = await getRevealedContactMethods(purchase.id, "AGENT_TO_BUYER");
  assert.deepEqual(methods, ["PHONE"]);
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.ok(lp.externalContactRevealedAt, "debe quedar fijado tras el primer reveal");
});

test("revealOwnContact: protección bilateral — no revela el contacto del comprador", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await revealOwnContact({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    methods: ["PHONE", "WHATSAPP"],
    noticeVersion: NOTICE_V1,
  });
  const buyerSide = await getRevealedContactMethods(purchase.id, "BUYER_TO_AGENT");
  assert.deepEqual(buyerSide, [], "el camino A nunca debe revelar el contacto del comprador");
});

test("revealOwnContact: rechaza revelar un método que el agente no tiene registrado", async () => {
  const agent = await makeAgent(100); // sin whatsapp
  const buyerReq = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(buyerReq.request.id);
  const purchase = await purchaseWithCredits({
    agentUserId: agent.user.id,
    agentProfileId: agent.profile.id,
    requestId: buyerReq.request.id,
  });
  await assert.rejects(
    revealOwnContact({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      methods: ["WHATSAPP"],
      noticeVersion: NOTICE_V1,
    }),
    PurchaseError,
  );
});

test("revealOwnContact: bloqueado mientras hay una devolución pendiente", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Número incorrecto",
  });
  await assert.rejects(
    revealOwnContact({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      methods: ["PHONE"],
      noticeVersion: NOTICE_V1,
    }),
    PurchaseError,
  );
});

test("revealOwnContact: un agente no puede revelar contacto de un lead que no le pertenece", async () => {
  const { purchase } = await setupPurchasedLead();
  const otherAgent = await makeAgent(50);
  await assert.rejects(
    revealOwnContact({
      agentProfileId: otherAgent.profile.id,
      agentUserId: otherAgent.user.id,
      leadPurchaseId: purchase.id,
      methods: ["PHONE"],
      noticeVersion: NOTICE_V1,
    }),
    PurchaseError,
  );
});

test("revealOwnContact: doble revelación simultánea del mismo método no duplica la fila", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  const call = () =>
    revealOwnContact({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      methods: ["PHONE"],
      noticeVersion: NOTICE_V1,
    });
  await Promise.all([call(), call()]);
  const count = await prisma.contactRevealEvent.count({
    where: { leadPurchaseId: purchase.id, direction: "AGENT_TO_BUYER", method: "PHONE" },
  });
  assert.equal(count, 1);
});

// ---------- Ver contacto del comprador: revealBuyerContact ----------

function revealParams(
  agent: { profile: { id: string }; user: { id: string } },
  leadPurchaseId: string,
) {
  return {
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId,
  };
}

test("ver contacto: tras comprar, el contacto del comprador no viaja ni en el detalle ni en la lista", async () => {
  const { agent, buyerReq } = await setupPurchasedLead();
  const detail = await getPurchasedLeadDetail(agent.profile.id, buyerReq.request.id);
  assert.deepEqual(detail!.contact, { visible: false, canReveal: true });
  const list = await getPurchasedLeadsForAgent(agent.profile.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].contact.visible, false);
  for (const payload of [JSON.stringify(detail), JSON.stringify(list)]) {
    assert.ok(!payload.includes(buyerReq.request.contactPhone), "teléfono oculto");
    assert.ok(!payload.includes(buyerReq.request.contactEmail!), "correo oculto");
  }
});

test("ver contacto: queda registrado quién, cuándo y con qué aviso, y no cambia las devoluciones", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  const result = await revealBuyerContact(revealParams(agent, purchase.id));
  assert.equal(result.revealed, true);

  const events = await prisma.contactRevealEvent.findMany({
    where: { leadPurchaseId: purchase.id, direction: "BUYER_TO_AGENT" },
  });
  assert.deepEqual(events.map((e) => e.method).sort(), ["EMAIL", "PHONE"]);
  for (const e of events) {
    assert.equal(e.path, "AGENT_INITIATED");
    assert.equal(e.revealedByUserId, agent.user.id);
    assert.equal(e.noticeVersion, BUYER_CONTACT_NOTICE_VERSION);
  }
  assert.equal(
    await prisma.auditLog.count({
      where: { action: "BUYER_CONTACT_REVEALED", entityId: purchase.id, userId: agent.user.id },
    }),
    1,
  );

  const detail = await getPurchasedLeadDetail(agent.profile.id, buyerReq.request.id);
  assert.deepEqual(detail!.contact, {
    visible: true,
    phone: buyerReq.request.contactPhone,
    email: buyerReq.request.contactEmail,
  });

  // Por ahora ver el contacto no bloquea las devoluciones ordinarias.
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.externalContactRevealedAt, null);
  await requestRefund({
    ...revealParams(agent, purchase.id),
    category: "LEAD_QUALITY",
    reason: "Número incorrecto",
  });
});

test("ver contacto: es idempotente y la doble pulsación simultánea registra una sola vez", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  const results = await Promise.all([
    revealBuyerContact(revealParams(agent, purchase.id)),
    revealBuyerContact(revealParams(agent, purchase.id)),
  ]);
  assert.equal(results.filter((r) => r.revealed).length, 1);
  assert.deepEqual(await revealBuyerContact(revealParams(agent, purchase.id)), { revealed: false });
  assert.equal(
    await prisma.contactRevealEvent.count({
      where: { leadPurchaseId: purchase.id, direction: "BUYER_TO_AGENT" },
    }),
    2,
  );
  assert.equal(
    await prisma.auditLog.count({ where: { action: "BUYER_CONTACT_REVEALED", entityId: purchase.id } }),
    1,
  );
});

test("ver contacto: un agente no puede ver el contacto de un lead que no le pertenece", async () => {
  const { purchase } = await setupPurchasedLead();
  const otherAgent = await makeAgent(50);
  await assert.rejects(revealBuyerContact(revealParams(otherAgent, purchase.id)), PurchaseError);
  assert.equal(
    await prisma.contactRevealEvent.count({
      where: { leadPurchaseId: purchase.id, direction: "BUYER_TO_AGENT" },
    }),
    0,
  );
});

test("ver contacto: no se puede pedir con una devolución pendiente ni con el lead liberado", async () => {
  const pending = await setupPurchasedLead();
  await requestRefund({
    ...revealParams(pending.agent, pending.purchase.id),
    category: "LEAD_QUALITY",
    reason: "Número incorrecto",
  });
  await assert.rejects(
    revealBuyerContact(revealParams(pending.agent, pending.purchase.id)),
    PurchaseError,
  );
  const detail = await getPurchasedLeadDetail(pending.agent.profile.id, pending.buyerReq.request.id);
  assert.deepEqual(detail!.contact, { visible: false, canReveal: false });

  const released = await setupPurchasedLead();
  await releaseLead(released.agent.profile.id, released.purchase.id, "Otro");
  await assert.rejects(
    revealBuyerContact(revealParams(released.agent, released.purchase.id)),
    PurchaseError,
  );
});

test("ver contacto: quien ya lo vio lo sigue viendo aunque pida una devolución", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  await revealBuyerContact(revealParams(agent, purchase.id));
  await requestRefund({
    ...revealParams(agent, purchase.id),
    category: "PLATFORM_ERROR",
    reason: "Error de la plataforma",
  });
  const detail = await getPurchasedLeadDetail(agent.profile.id, buyerReq.request.id);
  assert.equal(detail!.contact.visible, true);
});

test("ver contacto: una compra anterior a la activación se ve como siempre y no registra nada", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  await prisma.leadPurchase.update({
    where: { id: purchase.id },
    data: { purchasedAt: new Date(BUYER_CONTACT_REVEAL_FROM.getTime() - 60_000) },
  });
  const detail = await getPurchasedLeadDetail(agent.profile.id, buyerReq.request.id);
  assert.equal(detail!.contact.visible, true);
  assert.deepEqual(await revealBuyerContact(revealParams(agent, purchase.id)), { revealed: false });
  assert.equal(
    await prisma.contactRevealEvent.count({
      where: { leadPurchaseId: purchase.id, direction: "BUYER_TO_AGENT" },
    }),
    0,
  );
});

// ---------- Camino B: requestContactRelease / approve / reject / cancel ----------

test("Camino B completo: solicitar y aprobar revela ambas direcciones", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  const request = await requestContactRelease({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    leadPurchaseId: purchase.id,
    noticeVersion: NOTICE_V1,
  });
  await approveContactReleaseRequest({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    contactReleaseRequestId: request.id,
    methods: ["PHONE", "WHATSAPP"],
    approvalNoticeVersion: NOTICE_V1,
  });

  const agentSide = await getRevealedContactMethods(purchase.id, "AGENT_TO_BUYER");
  const buyerSide = await getRevealedContactMethods(purchase.id, "BUYER_TO_AGENT");
  assert.deepEqual(new Set(agentSide), new Set(["PHONE", "WHATSAPP"]));
  assert.ok(buyerSide.includes("PHONE"), "el comprador siempre revela su teléfono al aprobar");
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.ok(lp.externalContactRevealedAt);

  const updated = await prisma.contactReleaseRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.equal(updated.status, "APPROVED");
  assert.equal(updated.approvalNoticeVersion, NOTICE_V1);
});

test("requestContactRelease: máximo una solicitud pendiente por compra", async () => {
  const { buyerReq, purchase } = await setupPurchasedLead();
  await requestContactRelease({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    leadPurchaseId: purchase.id,
    noticeVersion: NOTICE_V1,
  });
  await assert.rejects(
    requestContactRelease({
      buyerProfileId: buyerReq.buyerProfile.id,
      buyerUserId: buyerReq.user.id,
      leadPurchaseId: purchase.id,
      noticeVersion: NOTICE_V1,
    }),
    PurchaseError,
  );
});

test("rejectContactReleaseRequest: rechazar no revela nada ni afecta la elegibilidad de devolución", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  const request = await requestContactRelease({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    leadPurchaseId: purchase.id,
    noticeVersion: NOTICE_V1,
  });
  await rejectContactReleaseRequest({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    contactReleaseRequestId: request.id,
  });
  const agentSide = await getRevealedContactMethods(purchase.id, "AGENT_TO_BUYER");
  const buyerSide = await getRevealedContactMethods(purchase.id, "BUYER_TO_AGENT");
  assert.deepEqual(agentSide, []);
  assert.deepEqual(buyerSide, []);
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.externalContactRevealedAt, null);
});

test("cancelContactReleaseRequest: el comprador puede cancelar mientras está pendiente", async () => {
  const { buyerReq, purchase } = await setupPurchasedLead();
  const request = await requestContactRelease({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    leadPurchaseId: purchase.id,
    noticeVersion: NOTICE_V1,
  });
  await cancelContactReleaseRequest({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    contactReleaseRequestId: request.id,
  });
  const updated = await prisma.contactReleaseRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.equal(updated.status, "CANCELLED");
});

test("cancelContactReleaseRequest: otro comprador no puede cancelar una solicitud ajena", async () => {
  const { buyerReq, purchase } = await setupPurchasedLead();
  const request = await requestContactRelease({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    leadPurchaseId: purchase.id,
    noticeVersion: NOTICE_V1,
  });
  const otherBuyer = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(otherBuyer.request.id);
  await assert.rejects(
    cancelContactReleaseRequest({
      buyerProfileId: otherBuyer.buyerProfile.id,
      buyerUserId: otherBuyer.user.id,
      contactReleaseRequestId: request.id,
    }),
    PurchaseError,
  );
});

test("approveContactReleaseRequest: otro agente no puede aprobar una solicitud que no es suya", async () => {
  const { buyerReq, purchase } = await setupPurchasedLead();
  const request = await requestContactRelease({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    leadPurchaseId: purchase.id,
    noticeVersion: NOTICE_V1,
  });
  const otherAgent = await makeAgentWithWhatsapp(50);
  await assert.rejects(
    approveContactReleaseRequest({
      agentProfileId: otherAgent.profile.id,
      agentUserId: otherAgent.user.id,
      contactReleaseRequestId: request.id,
      methods: ["PHONE"],
      approvalNoticeVersion: NOTICE_V1,
    }),
    PurchaseError,
  );
});

test("approveContactReleaseRequest: bloqueado mientras hay una devolución pendiente", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  const request = await requestContactRelease({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    leadPurchaseId: purchase.id,
    noticeVersion: NOTICE_V1,
  });
  await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
  });
  await assert.rejects(
    approveContactReleaseRequest({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      contactReleaseRequestId: request.id,
      methods: ["PHONE"],
      approvalNoticeVersion: NOTICE_V1,
    }),
    PurchaseError,
  );
});

// ---------- Concurrencia real contra Postgres ----------

test("concurrencia: dos requestContactRelease simultáneas — solo una queda PENDING", async () => {
  const { buyerReq, purchase } = await setupPurchasedLead();
  const call = () =>
    requestContactRelease({
      buyerProfileId: buyerReq.buyerProfile.id,
      buyerUserId: buyerReq.user.id,
      leadPurchaseId: purchase.id,
      noticeVersion: NOTICE_V1,
    });
  const results = await Promise.allSettled([call(), call()]);
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1, "exactamente una debe crear la solicitud");
  assert.equal(rejected.length, 1, "la otra debe fallar limpio, nunca duplicar");
  const pendingCount = await prisma.contactReleaseRequest.count({
    where: { leadPurchaseId: purchase.id, status: "PENDING" },
  });
  assert.equal(pendingCount, 1);
});

test("concurrencia: revealOwnContact y requestRefund(LEAD_QUALITY) simultáneos nunca dejan un estado inconsistente", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  const reveal = () =>
    revealOwnContact({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      methods: ["PHONE"],
      noticeVersion: NOTICE_V1,
    });
  const refund = () =>
    requestRefund({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      category: "LEAD_QUALITY",
      reason: "Lead duplicado",
    });
  const results = await Promise.allSettled([reveal(), refund()]);
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  assert.equal(fulfilled.length, 1, "exactamente una de las dos debe ganar la carrera");

  // Invariante de negocio: si existe una RefundRequest LEAD_QUALITY para
  // este lead, el contacto no puede estar revelado, y viceversa.
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  const refundRow = await prisma.refundRequest.findFirst({ where: { leadPurchaseId: purchase.id } });
  if (refundRow) {
    assert.equal(lp.externalContactRevealedAt, null, "no puede haber RefundRequest LEAD_QUALITY con contacto ya revelado");
  } else {
    assert.ok(lp.externalContactRevealedAt, "si no se creó la RefundRequest, el reveal debe haber ganado");
  }
});

// ---------- Matriz de elegibilidad de devoluciones ----------

test("isEligibleForRefundCategory: matriz completa antes/después de revelar", () => {
  const base = { status: "CONTACTED" as const, contactedAt: new Date(Date.now() - 100 * 3600 * 1000) };
  const notRevealed = { ...base, externalContactRevealedAt: null };
  const revealed = { ...base, externalContactRevealedAt: new Date() };

  assert.equal(isEligibleForRefundCategory("NO_RESPONSE", notRevealed, 48), true);
  assert.equal(isEligibleForRefundCategory("LEAD_QUALITY", notRevealed, 48), true);
  assert.equal(isEligibleForRefundCategory("PLATFORM_ERROR", notRevealed, 48), true);

  assert.equal(isEligibleForRefundCategory("NO_RESPONSE", revealed, 48), false);
  assert.equal(isEligibleForRefundCategory("LEAD_QUALITY", revealed, 48), false);
  assert.equal(isEligibleForRefundCategory("PLATFORM_ERROR", revealed, 48), true);
});

test("requestRefund de punta a punta: NO_RESPONSE y LEAD_QUALITY bloqueadas tras revelar, PLATFORM_ERROR sigue elegible", async () => {
  const leadA = await setupPurchasedLead();
  const leadB = await setupPurchasedLead();
  const leadC = await setupPurchasedLead();
  await markContactedLongAgo(leadA.purchase.id);

  for (const { agent, purchase } of [leadA, leadB, leadC]) {
    await revealOwnContact({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      methods: ["PHONE"],
      noticeVersion: NOTICE_V1,
    });
  }

  await assert.rejects(
    requestRefund({
      agentProfileId: leadA.agent.profile.id,
      agentUserId: leadA.agent.user.id,
      leadPurchaseId: leadA.purchase.id,
      category: "NO_RESPONSE",
      reason: "No respondió",
    }),
    PurchaseError,
  );
  await assert.rejects(
    requestRefund({
      agentProfileId: leadB.agent.profile.id,
      agentUserId: leadB.agent.user.id,
      leadPurchaseId: leadB.purchase.id,
      category: "LEAD_QUALITY",
      reason: "Lead duplicado",
    }),
    PurchaseError,
  );
  const created = await requestRefund({
    agentProfileId: leadC.agent.profile.id,
    agentUserId: leadC.agent.user.id,
    leadPurchaseId: leadC.purchase.id,
    category: "PLATFORM_ERROR",
    reason: "Cobro duplicado por un error de la plataforma",
  });
  assert.equal(created.category, "PLATFORM_ERROR");
  assert.equal(created.status, "PENDING");
});

// ---------- Validación de la reclamación: categoría/motivo/evidencia (Etapa 2.1) ----------

test("requestRefundSchema: acepta las tres categorías con un motivo válido", () => {
  for (const category of ["NO_RESPONSE", "LEAD_QUALITY", "PLATFORM_ERROR"] as const) {
    const parsed = requestRefundSchema.safeParse({ category, reason: "El usuario no respondió" });
    assert.equal(parsed.success, true, `categoría ${category} debe ser válida`);
  }
});

test("requestRefundSchema: rechaza sin categoría (no preselecciona ninguna) y con categoría inválida", () => {
  assert.equal(requestRefundSchema.safeParse({ reason: "Motivo" }).success, false);
  assert.equal(
    requestRefundSchema.safeParse({ category: "", reason: "Motivo" }).success,
    false,
  );
  assert.equal(
    requestRefundSchema.safeParse({ category: "INVENTADA", reason: "Motivo" }).success,
    false,
  );
});

test("requestRefundSchema/requestRefund: rechazan un motivo vacío, solo espacios, o demasiado largo", async () => {
  assert.equal(
    requestRefundSchema.safeParse({ category: "LEAD_QUALITY", reason: "" }).success,
    false,
  );
  assert.equal(
    requestRefundSchema.safeParse({ category: "LEAD_QUALITY", reason: "   " }).success,
    false,
  );
  assert.equal(
    requestRefundSchema.safeParse({ category: "LEAD_QUALITY", reason: "a".repeat(1001) }).success,
    false,
  );

  const { agent, purchase } = await setupPurchasedLead();
  await assert.rejects(
    requestRefund({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      category: "LEAD_QUALITY",
      reason: "   ",
    }),
    PurchaseError,
  );
  const count = await prisma.refundRequest.count({ where: { leadPurchaseId: purchase.id } });
  assert.equal(count, 0, "un motivo inválido no debe crear ninguna RefundRequest");
});

test("requestRefund: evidencia es opcional y se guarda como texto libre cuando se provee", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  const created = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
    evidence: "Captura de pantalla adjunta en el ticket #123",
  });
  assert.equal(created.evidence, "Captura de pantalla adjunta en el ticket #123");

  const { agent: agent2, purchase: purchase2 } = await setupPurchasedLead();
  const createdSinEvidencia = await requestRefund({
    agentProfileId: agent2.profile.id,
    agentUserId: agent2.user.id,
    leadPurchaseId: purchase2.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
  });
  assert.equal(createdSinEvidencia.evidence, null);
});

test("requestRefund: categoría no elegible (NO_RESPONSE sobre un lead que no está CONTACTED) rechazada por el servidor", async () => {
  const { agent, purchase } = await setupPurchasedLead(); // status PURCHASED, nunca contactado
  await assert.rejects(
    requestRefund({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      category: "NO_RESPONSE",
      reason: "No respondió",
    }),
    PurchaseError,
  );
  const count = await prisma.refundRequest.count({ where: { leadPurchaseId: purchase.id } });
  assert.equal(count, 0, "una categoría no elegible nunca debe crear la RefundRequest");
});

// El error dice la causa concreta (antes era un solo texto con tres causas posibles).
async function refundErrorMessage(
  c: Awaited<ReturnType<typeof setupPurchasedLead>>,
  category: "NO_RESPONSE" | "LEAD_QUALITY" | "PLATFORM_ERROR",
): Promise<string> {
  try {
    await requestRefund({
      agentProfileId: c.agent.profile.id,
      agentUserId: c.agent.user.id,
      leadPurchaseId: c.purchase.id,
      category,
      reason: "Prueba",
    });
  } catch (err) {
    assert.ok(err instanceof PurchaseError);
    return err.message;
  }
  assert.fail("debía rechazarse");
}

test("requestRefund: el error explica la causa — el agente todavía no le escribió al comprador", async () => {
  const c = await setupPurchasedLead(); // PURCHASED, nunca contactado
  const text = await refundErrorMessage(c, "NO_RESPONSE");
  assert.match(text, /Primero escríbele al comprador por el chat/);
});

test("requestRefund: el error dice desde cuándo se podrá pedir cuando solo falta tiempo", async () => {
  const c = await setupPurchasedLead();
  const contactedAt = new Date(Date.now() - 10 * 60 * 60 * 1000);
  await prisma.leadPurchase.update({ where: { id: c.purchase.id }, data: { status: "CONTACTED", contactedAt } });
  const hours = await getRefundEligibleHours();

  const text = await refundErrorMessage(c, "NO_RESPONSE");
  assert.match(text, new RegExp(`Todavía no pasaron las ${hours} horas`));
  assert.ok(
    text.includes(formatDateTime(new Date(contactedAt.getTime() + hours * 60 * 60 * 1000))),
    "incluye la fecha y hora exactas desde las que se podrá pedir",
  );
  assert.equal(await prisma.refundRequest.count({ where: { leadPurchaseId: c.purchase.id } }), 0);
});

test("requestRefund: el error dice que ya compartió su contacto y qué categoría sigue disponible", async () => {
  const c = await setupPurchasedLead();
  await markContactedLongAgo(c.purchase.id);
  await revealOwnContact({
    agentProfileId: c.agent.profile.id,
    agentUserId: c.agent.user.id,
    leadPurchaseId: c.purchase.id,
    methods: ["PHONE"],
    noticeVersion: "v1",
  });
  const text = await refundErrorMessage(c, "NO_RESPONSE");
  assert.match(text, /Ya compartiste tu contacto/);
  assert.match(text, /Error de la plataforma/);
});

test("requestRefund: el error dice que el lead ya no está activo", async () => {
  const c = await setupPurchasedLead();
  await prisma.leadPurchase.update({ where: { id: c.purchase.id }, data: { status: "RELEASED" } });
  const text = await refundErrorMessage(c, "LEAD_QUALITY");
  assert.match(text, /ya no está activo.*«Liberado»/);
});

test("decisionReasonSchema: rechaza vacío/solo espacios y demasiado largo, acepta un texto normal", () => {
  assert.equal(decisionReasonSchema.safeParse("").success, false);
  assert.equal(decisionReasonSchema.safeParse("   ").success, false);
  assert.equal(decisionReasonSchema.safeParse("a".repeat(1001)).success, false);
  assert.equal(decisionReasonSchema.safeParse("Verificado con el usuario").success, true);
});

// ---------- Atomicidad: historial y auditoría dentro de la transacción (Etapa 2.1) ----------

test("recordStatusChange y logAudit con tx: un error posterior dentro de la misma transacción revierte también el cambio de negocio", async () => {
  const { purchase } = await setupPurchasedLead();
  await markContactedLongAgo(purchase.id);

  const historyCountBefore = await prisma.leadStatusHistory.count({
    where: { leadPurchaseId: purchase.id },
  });
  const auditCountBefore = await prisma.auditLog.count({ where: { entityId: purchase.id } });

  await assert.rejects(
    prisma.$transaction(async (tx) => {
      // Mismo orden que requestRefund/approveRefund/rejectRefund: el
      // cambio de negocio primero, historial y auditoría DENTRO de la
      // misma tx usando `tx` — y acá, deliberadamente, un error después de
      // los tres, antes de que la transacción pueda confirmar.
      await tx.leadPurchase.update({
        where: { id: purchase.id },
        data: { status: "REFUND_REQUESTED", refundRequestedAt: new Date() },
      });
      await recordStatusChange(
        purchase.requestId,
        "CONTACTED",
        "REFUND_REQUESTED",
        { leadPurchaseId: purchase.id },
        tx,
      );
      await logAudit(
        { action: "TEST_FORCED_ROLLBACK", entityType: "LeadPurchase", entityId: purchase.id },
        tx,
      );
      throw new Error("fallo forzado después de negocio+historial+auditoría, antes del commit");
    }),
    /fallo forzado/,
  );

  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.status, "CONTACTED", "el cambio de estado de negocio debe revertirse");
  const historyCountAfter = await prisma.leadStatusHistory.count({
    where: { leadPurchaseId: purchase.id },
  });
  const auditCountAfter = await prisma.auditLog.count({ where: { entityId: purchase.id } });
  assert.equal(historyCountAfter, historyCountBefore, "el historial debe revertirse junto con el resto");
  assert.equal(auditCountAfter, auditCountBefore, "la auditoría debe revertirse junto con el resto");
});

test("approveRefund: historial y auditoría quedan escritos de forma atómica con el crédito al confirmar", async () => {
  const { agent, purchase } = await setupPurchasedLead(30);
  await markContactedLongAgo(purchase.id);
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  const request = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "NO_RESPONSE",
    reason: "No respondió",
  });
  await completeAuditFor(request.id, admin.id);

  await approveRefund({
    adminUserId: admin.id,
    refundRequestId: request.id,
    decisionReason: "Confirmado con el comprador",
  });

  const history = await prisma.leadStatusHistory.findMany({
    where: { leadPurchaseId: purchase.id, toStatus: "REFUNDED" },
  });
  assert.equal(history.length, 1, "debe quedar exactamente un registro de historial para REFUNDED");
  const audit = await prisma.auditLog.findMany({
    where: { entityType: "RefundRequest", entityId: request.id, action: "REFUND_APPROVED" },
  });
  assert.equal(audit.length, 1, "debe quedar exactamente una entrada de auditoría para la aprobación");
  const metadata = audit[0]!.metadata as { decisionReason?: string } | null;
  assert.equal(metadata?.decisionReason, "Confirmado con el comprador");
});

// ---------- Aprobación / rechazo de devoluciones ----------

test("approveRefund cambia el estado a REFUNDED y acredita el crédito", async () => {
  const { agent, purchase } = await setupPurchasedLead(30);
  await markContactedLongAgo(purchase.id);
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);

  const request = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "NO_RESPONSE",
    reason: "No respondió",
  });
  const balanceBefore = (await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } }))
    .creditsBalance;
  await completeAuditFor(request.id, admin.id);

  await approveRefund({ adminUserId: admin.id, refundRequestId: request.id, decisionReason: "Verificado" });

  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.status, "REFUNDED");
  const balanceAfter = (await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } }))
    .creditsBalance;
  assert.equal(balanceAfter, balanceBefore + purchase.creditsUsed);
  const updatedRequest = await prisma.refundRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.equal(updatedRequest.status, "APPROVED");
  assert.equal(updatedRequest.decisionReason, "Verificado");
});

test("rejectRefund restaura leadPurchaseStatusBefore (no CLOSED), pero bloquea re-presentar la misma categoría", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await markContactedLongAgo(purchase.id);
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);

  const request1 = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "NO_RESPONSE",
    reason: "No respondió",
  });
  await completeAuditFor(request1.id, admin.id);
  await rejectRefund({ adminUserId: admin.id, refundRequestId: request1.id, decisionReason: "Insuficiente" });

  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.status, "CONTACTED", "debe volver al estado previo, no a CLOSED");

  // Re-presentar la MISMA categoría ya rechazada queda bloqueado: sin este
  // guardrail, las mismas condiciones de elegibilidad (mismo contactedAt,
  // mismo elapsedHours) siguen cumplidas y permitirían re-intentar de
  // inmediato, sin ningún período de espera.
  await assert.rejects(
    requestRefund({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      category: "NO_RESPONSE",
      reason: "Nuevo intento, sigue sin responder",
    }),
    PurchaseError,
  );

  // Una categoría distinta (y elegible) sigue disponible — el lead no
  // queda bloqueado para toda futura reclamación, solo para repetir la que
  // ya fue evaluada y rechazada.
  const request2 = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "El lead no correspondía a la zona solicitada",
  });
  assert.notEqual(request2.id, request1.id);

  const allRequests = await prisma.refundRequest.findMany({ where: { leadPurchaseId: purchase.id } });
  assert.equal(allRequests.length, 2, "ambos intentos deben conservarse, nunca sobrescribirse");
  const stillThere = await prisma.refundRequest.findUniqueOrThrow({ where: { id: request1.id } });
  assert.equal(stillThere.status, "REJECTED", "la decisión anterior no debe alterarse");
});

test("approveRefund/rejectRefund: no se puede procesar la misma solicitud dos veces, ni modificar su decisionReason ya fijado", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await markContactedLongAgo(purchase.id);
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  const request = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "NO_RESPONSE",
    reason: "No respondió",
  });
  await completeAuditFor(request.id, admin.id);
  await approveRefund({
    adminUserId: admin.id,
    refundRequestId: request.id,
    decisionReason: "Verificado, el usuario confirmó que nunca lo contactaron",
  });
  await assert.rejects(
    approveRefund({
      adminUserId: admin.id,
      refundRequestId: request.id,
      decisionReason: "Segundo intento de aprobar",
    }),
    PurchaseError,
  );
  await assert.rejects(
    rejectRefund({
      adminUserId: admin.id,
      refundRequestId: request.id,
      decisionReason: "Intento de rechazar algo ya aprobado",
    }),
    PurchaseError,
  );
  // La decisión y su motivo quedan exactamente como los fijó la primera
  // decisión — ninguna de las dos llamadas posteriores los tocó.
  const stillDecided = await prisma.refundRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.equal(stillDecided.status, "APPROVED");
  assert.equal(
    stillDecided.decisionReason,
    "Verificado, el usuario confirmó que nunca lo contactaron",
  );
});

// ---------- decisionReason obligatorio (Etapa 2.1) ----------

test("approveRefund rechaza decisionReason vacío o compuesto solo de espacios", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await markContactedLongAgo(purchase.id);
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  const request = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "NO_RESPONSE",
    reason: "No respondió",
  });
  await assert.rejects(
    approveRefund({ adminUserId: admin.id, refundRequestId: request.id, decisionReason: "" }),
    PurchaseError,
  );
  await assert.rejects(
    approveRefund({ adminUserId: admin.id, refundRequestId: request.id, decisionReason: "   " }),
    PurchaseError,
  );
  // Sigue PENDING: el rechazo de la validación no debe haber alterado nada.
  const stillPending = await prisma.refundRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.equal(stillPending.status, "PENDING");
  assert.equal(stillPending.decisionReason, null);
});

test("rejectRefund rechaza decisionReason vacío o compuesto solo de espacios", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
  });
  const request = await prisma.refundRequest.findFirstOrThrow({
    where: { leadPurchaseId: purchase.id, status: "PENDING" },
  });
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  await assert.rejects(
    rejectRefund({ adminUserId: admin.id, refundRequestId: request.id, decisionReason: "   " }),
    PurchaseError,
  );
  const stillPending = await prisma.refundRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.equal(stillPending.status, "PENDING");
});

test("concurrencia: dos requestRefund simultáneas para la misma compra — solo una queda PENDING", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await markContactedLongAgo(purchase.id);
  const call = () =>
    requestRefund({
      agentProfileId: agent.profile.id,
      agentUserId: agent.user.id,
      leadPurchaseId: purchase.id,
      category: "NO_RESPONSE",
      reason: "No respondió",
    });
  const results = await Promise.allSettled([call(), call()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  const pendingCount = await prisma.refundRequest.count({
    where: { leadPurchaseId: purchase.id, status: "PENDING" },
  });
  assert.equal(pendingCount, 1);
});

test("concurrencia: approveRefund y rejectRefund simultáneos sobre la misma solicitud — solo uno surte efecto", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await markContactedLongAgo(purchase.id);
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  const request = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "NO_RESPONSE",
    reason: "No respondió",
  });
  await completeAuditFor(request.id, admin.id);
  const startedAt = Date.now();
  const results = await Promise.allSettled([
    approveRefund({ adminUserId: admin.id, refundRequestId: request.id, decisionReason: "Aprobando" }),
    rejectRefund({ adminUserId: admin.id, refundRequestId: request.id, decisionReason: "Rechazando" }),
  ]);
  const elapsedMs = Date.now() - startedAt;
  // Guarda de regresión: el autobloqueo encontrado en la Etapa 2 (llamar
  // recordStatusChange/logAudit con el cliente prisma global mientras tx
  // sostenía el FOR UPDATE) solo se resolvía vía el timeout de 5000ms de
  // Prisma. Ahora que ambas aceptan `tx` y corren dentro de la misma
  // transacción, esta carrera debe resolverse en milisegundos reales de
  // Postgres, nunca cerca de ese timeout.
  assert.ok(
    elapsedMs < 3000,
    `no debe reaparecer el autobloqueo de la Etapa 2 (tardó ${elapsedMs}ms)`,
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const updated = await prisma.refundRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.ok(updated.status === "APPROVED" || updated.status === "REJECTED");
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.status, updated.status === "APPROVED" ? "REFUNDED" : "CONTACTED");
});

// ---------- Auditoría de devolución (RefundAudit, Etapa 2) ----------

test("isAuditComplete exige los 6 ítems del checklist, ninguno es opcional", () => {
  assert.equal(isAuditComplete(FULL_CHECKLIST), true);
  for (const key of Object.keys(FULL_CHECKLIST) as (keyof RefundAuditChecklist)[]) {
    assert.equal(
      isAuditComplete({ ...FULL_CHECKLIST, [key]: false }),
      false,
      `debe dar false si falta ${key}`,
    );
  }
});

test("approveRefund/rejectRefund rechazan decidir sin una auditoría completa", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await markContactedLongAgo(purchase.id);
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  const request = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "NO_RESPONSE",
    reason: "No respondió",
  });

  // La fila de RefundAudit ya existe (requestRefund la crea atómicamente),
  // pero sin completar — eso es lo que approveRefund/rejectRefund exigen.
  await assert.rejects(
    approveRefund({ adminUserId: admin.id, refundRequestId: request.id, decisionReason: "Aprobando" }),
    PurchaseError,
  );
  await assert.rejects(
    rejectRefund({ adminUserId: admin.id, refundRequestId: request.id, decisionReason: "Rechazando" }),
    PurchaseError,
  );

  // Checklist incompleto.
  await updateRefundAuditChecklist({
    refundRequestId: request.id,
    patch: { reviewedClaimInfo: true, reviewedOriginalRequest: true },
  });
  await assert.rejects(
    approveRefund({ adminUserId: admin.id, refundRequestId: request.id, decisionReason: "Aprobando" }),
    PurchaseError,
  );

  // El estado no debe haberse movido por ninguno de los intentos fallidos.
  const stillPending = await prisma.refundRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.equal(stillPending.status, "PENDING");
});

test("updateRefundAuditChecklist es inmutable una vez completada la auditoría", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  const request = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
  });
  await completeAuditFor(request.id, admin.id);

  await assert.rejects(
    updateRefundAuditChecklist({
      refundRequestId: request.id,
      patch: { reviewedClaimInfo: false },
    }),
    PurchaseError,
  );
  await assert.rejects(
    completeRefundAudit({ refundRequestId: request.id, adminUserId: admin.id }),
    PurchaseError,
  );
  const audit = await prisma.refundAudit.findUniqueOrThrow({ where: { refundRequestId: request.id } });
  assert.equal(audit.reviewedClaimInfo, true, "no debe haberse podido desmarcar tras completar");
});

test("completeRefundAudit rechaza completar si el checklist no está 100% marcado", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  const request = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "PLATFORM_ERROR",
    reason: "Error de la plataforma",
  });
  await updateRefundAuditChecklist({
    refundRequestId: request.id,
    patch: { ...FULL_CHECKLIST, reviewedContactReveal: false },
  });

  await assert.rejects(
    completeRefundAudit({ refundRequestId: request.id, adminUserId: admin.id }),
    PurchaseError,
  );
  const audit = await prisma.refundAudit.findUniqueOrThrow({ where: { refundRequestId: request.id } });
  assert.equal(audit.completedAt, null);
});

test("concurrencia: dos completeRefundAudit simultáneos sobre la misma auditoría — solo uno surte efecto", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  const request = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
  });
  await updateRefundAuditChecklist({ refundRequestId: request.id, patch: FULL_CHECKLIST });

  const call = () => completeRefundAudit({ refundRequestId: request.id, adminUserId: admin.id });
  const results = await Promise.allSettled([call(), call()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
});

// ---------- Interacciones con las 5 funciones legacy ----------

test("releaseLead falla mientras hay una devolución pendiente", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
  });
  await assert.rejects(
    releaseLead(agent.profile.id, purchase.id, "Otro"),
    PurchaseError,
  );
});

test("markBuyerOutcome: un comprador no puede actuar sobre la solicitud de otro", async () => {
  const { buyerReq, purchase } = await setupPurchasedLead();
  const otherBuyer = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(otherBuyer.request.id);
  await assert.rejects(
    markBuyerOutcome(otherBuyer.buyerProfile.id, purchase.id, "NO_CONTACT"),
    PurchaseError,
  );
  // El dueño real sigue pudiendo.
  await markBuyerOutcome(buyerReq.buyerProfile.id, purchase.id, "NO_CONTACT");
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.status, "NO_CONTACT");
});

test("reactivateLeadPurchase: sigue exigiendo NO_CONTACT/NO_MATCH, ahora de forma atómica", async () => {
  const { purchase } = await setupPurchasedLead(); // status PURCHASED, no elegible
  await assert.rejects(
    reactivateLeadPurchase("admin-test-id", purchase.id),
    PurchaseError,
  );
});

test("markAppointmentScheduled falla mientras hay una devolución pendiente", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
  });
  await assert.rejects(
    markAppointmentScheduled(agent.profile.id, purchase.id),
    PurchaseError,
  );
});

// ---------- Autorización adicional ----------

test("requestRefund: un agente no puede pedir devolución de un lead que no le pertenece", async () => {
  const { purchase } = await setupPurchasedLead();
  const otherAgent = await makeAgent(50);
  await assert.rejects(
    requestRefund({
      agentProfileId: otherAgent.profile.id,
      agentUserId: otherAgent.user.id,
      leadPurchaseId: purchase.id,
      category: "LEAD_QUALITY",
      reason: "Lead duplicado",
    }),
    PurchaseError,
  );
});

// ---------- Contacto externo: el comprador pide, el agente decide ----------

async function pedirContacto(buyerReq: Awaited<ReturnType<typeof setupPurchasedLead>>["buyerReq"], leadPurchaseId: string) {
  return requestContactRelease({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    leadPurchaseId,
    noticeVersion: NOTICE_V1,
  });
}

test("contacto externo: tras un rechazo el comprador espera 24 h antes de volver a pedir", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  const first = await pedirContacto(buyerReq, purchase.id);
  await rejectContactReleaseRequest({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    contactReleaseRequestId: first.id,
  });

  // Recién rechazada: no puede volver a pedir.
  await assert.rejects(pedirContacto(buyerReq, purchase.id), /24 horas/);

  // Pasadas 25 horas desde el rechazo, sí.
  await prisma.contactReleaseRequest.update({
    where: { id: first.id },
    data: { decidedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
  });
  const second = await pedirContacto(buyerReq, purchase.id);
  assert.equal(second.status, "PENDING");
});

test("contacto externo: cancelar no activa la espera de 24 h", async () => {
  const { buyerReq, purchase } = await setupPurchasedLead();
  const first = await pedirContacto(buyerReq, purchase.id);
  await cancelContactReleaseRequest({
    buyerProfileId: buyerReq.buyerProfile.id,
    buyerUserId: buyerReq.user.id,
    contactReleaseRequestId: first.id,
  });
  const second = await pedirContacto(buyerReq, purchase.id);
  assert.equal(second.status, "PENDING");
});

test("contacto externo: no se puede pedir si el lead ya no está activo", async () => {
  for (const status of ["REFUNDED", "RELEASED", "REFUND_REQUESTED"] as const) {
    const { buyerReq, purchase } = await setupPurchasedLead();
    await prisma.leadPurchase.update({ where: { id: purchase.id }, data: { status } });
    await assert.rejects(pedirContacto(buyerReq, purchase.id), PurchaseError, status);
    const count = await prisma.contactReleaseRequest.count({ where: { leadPurchaseId: purchase.id } });
    assert.equal(count, 0, `no debe quedar solicitud en ${status}`);
  }
});

test("contacto externo: no se vuelve a pedir si el agente ya compartió su contacto", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  const request = await pedirContacto(buyerReq, purchase.id);
  await approveContactReleaseRequest({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    contactReleaseRequestId: request.id,
    methods: ["WHATSAPP"],
    approvalNoticeVersion: NOTICE_V1,
  });
  await assert.rejects(pedirContacto(buyerReq, purchase.id), /ya compartió/);
});

test("contacto externo: el agente no puede aprobar en un lead ya devuelto ni liberado", async () => {
  for (const status of ["REFUNDED", "RELEASED"] as const) {
    const { agent, buyerReq, purchase } = await setupPurchasedLead();
    const request = await pedirContacto(buyerReq, purchase.id);
    await prisma.leadPurchase.update({ where: { id: purchase.id }, data: { status } });
    await assert.rejects(
      approveContactReleaseRequest({
        agentProfileId: agent.profile.id,
        agentUserId: agent.user.id,
        contactReleaseRequestId: request.id,
        methods: ["PHONE"],
        approvalNoticeVersion: NOTICE_V1,
      }),
      PurchaseError,
      status,
    );
    assert.deepEqual(await getRevealedContactMethods(purchase.id, "AGENT_TO_BUYER"), []);
    assert.deepEqual(await getRevealedContactMethods(purchase.id, "BUYER_TO_AGENT"), []);
  }
});

test("contacto externo: el aviso al agente lleva el nombre protegido, no el apellido", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  await prisma.user.update({
    where: { id: buyerReq.user.id },
    data: { name: "Luis Morales", firstNames: "Luis", lastNames: "Morales" },
  });
  await prisma.propertyRequest.update({ where: { id: buyerReq.request.id }, data: { contactName: "Luis Morales" } });
  await pedirContacto(buyerReq, purchase.id);

  const notice = await prisma.notification.findFirstOrThrow({
    where: { userId: agent.user.id, type: "contact_release_requested" },
  });
  assert.match(notice.message, /^Luis M\.\.\. quiere hablar contigo/);
  assert.doesNotMatch(notice.message, /Morales/);
});

test("contacto externo: pedir, aprobar y rechazar dejan registro y avisos guardados", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  const request = await pedirContacto(buyerReq, purchase.id);

  const toAgent = await prisma.notification.findMany({
    where: { userId: agent.user.id, type: "contact_release_requested" },
  });
  assert.equal(toAgent.length, 1, "el agente recibe el aviso de la solicitud");

  await rejectContactReleaseRequest({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    contactReleaseRequestId: request.id,
  });
  const toBuyer = await prisma.notification.findMany({
    where: { userId: buyerReq.user.id, type: "contact_release_rejected" },
  });
  assert.equal(toBuyer.length, 1, "el comprador recibe el aviso del rechazo");

  const audit = await prisma.auditLog.findMany({
    where: { entityId: request.id, entityType: "ContactReleaseRequest" },
    select: { action: true },
  });
  assert.deepEqual(
    new Set(audit.map((a) => a.action)),
    new Set(["CONTACT_RELEASE_REQUESTED", "CONTACT_RELEASE_REJECTED"]),
  );
});

test("contacto externo: aprobar comparte solo lo elegido, avisa al comprador y bloquea la devolución ordinaria", async () => {
  const { agent, buyerReq, purchase } = await setupPurchasedLead();
  const request = await pedirContacto(buyerReq, purchase.id);
  await approveContactReleaseRequest({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    contactReleaseRequestId: request.id,
    methods: ["WHATSAPP"],
    approvalNoticeVersion: NOTICE_V1,
  });
  assert.deepEqual(await getRevealedContactMethods(purchase.id, "AGENT_TO_BUYER"), ["WHATSAPP"]);
  const toBuyer = await prisma.notification.count({
    where: { userId: buyerReq.user.id, type: "contact_release_approved" },
  });
  assert.equal(toBuyer, 1);
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.ok(lp.externalContactRevealedAt, "compartir contacto bloquea la devolución ordinaria");
});

test("contacto externo: los mensajes de error que ve el agente usan «tú», no voseo", async () => {
  const { agent, purchase } = await setupPurchasedLead();
  const noPhone = await makeAgent(10); // sin WhatsApp registrado
  const buyerReq2 = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(buyerReq2.request.id);
  const purchase2 = await purchaseWithCredits({
    agentUserId: noPhone.user.id,
    agentProfileId: noPhone.profile.id,
    requestId: buyerReq2.request.id,
  });
  const messages: string[] = [];
  const own = (a: typeof agent, leadPurchaseId: string, methods: ("PHONE" | "WHATSAPP")[]) => () =>
    revealOwnContact({
      agentProfileId: a.profile.id,
      agentUserId: a.user.id,
      leadPurchaseId,
      methods,
      noticeVersion: NOTICE_V1,
    });
  for (const attempt of [own(agent, purchase.id, []), own(noPhone, purchase2.id, ["WHATSAPP"])]) {
    try {
      await attempt();
    } catch (e) {
      messages.push((e as Error).message);
    }
  }
  assert.equal(messages.length, 2);
  for (const message of messages) {
    assert.doesNotMatch(message, /Elegí|tenés|Seleccioná|podés/i, message);
  }
});

// ---------- Costo de desbloqueo editable por el administrador ----------

test("el costo que fija el administrador es el que se cobra, y queda guardado en la compra y el historial", async () => {
  await withSetting("unlock_cost_comprar", "12", async () => {
    const agent = await makeAgent(30);
    const buyerReq = await makeBuyerRequest("COMPRAR");
    createdRequestIds.push(buyerReq.request.id);

    const purchase = await purchaseWithCredits({
      agentUserId: agent.user.id,
      agentProfileId: agent.profile.id,
      requestId: buyerReq.request.id,
    });

    assert.equal(purchase.creditsUsed, 12);
    const after = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
    assert.equal(after.creditsBalance, 30 - 12);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: purchase.paymentId! } });
    assert.equal(Number(payment.amount), 12);
    const ledger = await prisma.creditLedgerEntry.findFirst({
      where: { agentId: agent.profile.id, leadPurchaseId: purchase.id },
    });
    assert.equal(ledger?.amount, -12);
  });
});

test("el costo de alquiler se edita aparte del de compra", async () => {
  await withSetting("unlock_cost_alquilar", "3", async () => {
    assert.equal(await getUnlockCost("ALQUILAR"), 3);
    assert.equal(await getUnlockCost("COMPRAR"), 10);
  });
});

test("un valor guardado que no sirve (texto, cero, negativo, decimal o enorme) vuelve al costo de fábrica", async () => {
  for (const bad of ["abc", "0", "-5", "10.5", "9999", "", "  "]) {
    await withSetting("unlock_cost_comprar", bad, async () => {
      assert.equal(await getUnlockCost("COMPRAR"), 10, `valor guardado «${bad}»`);
    });
  }
});

test("cambiar el costo después NO altera lo ya comprado: la devolución devuelve lo que costó entonces", async () => {
  const { agent, purchase } = await setupPurchasedLead(30);
  assert.equal(purchase.creditsUsed, 10);
  await markContactedLongAgo(purchase.id);
  const admin = await prisma.user.create({
    data: {
      email: `test-admin-precio-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(admin.id);
  const refund = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "NO_RESPONSE",
    reason: "No respondió",
  });
  await completeAuditFor(refund.id, admin.id);
  const balanceBefore = (await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } }))
    .creditsBalance;

  // El administrador sube el costo a 25 ANTES de aprobar la devolución.
  await withSetting("unlock_cost_comprar", "25", async () => {
    await approveRefund({ adminUserId: admin.id, refundRequestId: refund.id, decisionReason: "Verificado" });
  });

  const balanceAfter = (await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } }))
    .creditsBalance;
  assert.equal(balanceAfter, balanceBefore + 10, "devuelve los 10 que costó, no los 25 de ahora");
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.creditsUsed, 10);
});

test("si el costo cambió desde que el agente lo vio, no se cobra ni se desbloquea nada", async () => {
  const agent = await makeAgent(30);
  const buyerReq = await makeBuyerRequest("COMPRAR");
  createdRequestIds.push(buyerReq.request.id);

  // El agente vio 7 créditos; hoy cuesta 10.
  await assert.rejects(
    purchaseWithCredits({
      agentUserId: agent.user.id,
      agentProfileId: agent.profile.id,
      requestId: buyerReq.request.id,
      expectedCost: 7,
    }),
    (e: unknown) => e instanceof PurchaseError && /cambió/.test(e.message) && /10 créditos/.test(e.message),
  );
  const profile = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
  assert.equal(profile.creditsBalance, 30, "no se descontó nada");
  const created = await prisma.leadPurchase.count({
    where: { agentId: agent.profile.id, requestId: buyerReq.request.id },
  });
  assert.equal(created, 0);

  // Con el costo correcto sí se desbloquea.
  const purchase = await purchaseWithCredits({
    agentUserId: agent.user.id,
    agentProfileId: agent.profile.id,
    requestId: buyerReq.request.id,
    expectedCost: 10,
  });
  assert.equal(purchase.creditsUsed, 10);
});
