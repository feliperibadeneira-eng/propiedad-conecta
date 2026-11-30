// getMarketplaceMetrics() agrega sobre TODA la base — no hay forma de
// aislarla con un RUN_ID como el resto de los tests. Por eso cada test
// mide un delta (antes/después de crear datos propios) en vez de asumir
// un total absoluto; así funciona sin importar qué más haya en la DB
// (seed, otras corridas, datos manuales).
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { getMarketplaceMetrics, ecuadorTodayStart, listRefundRequests } from "./admin";
import {
  purchaseWithCredits,
  requestRefund,
  approveRefund,
  rejectRefund,
  updateRefundAuditChecklist,
  completeRefundAudit,
  type RefundAuditChecklist,
} from "./purchase";
import { createProperty } from "./properties";
import { shareProperty } from "./propertyShares";

const RUN_ID = Date.now().toString(36);
const createdUserIds: string[] = [];
const createdRequestIds: string[] = [];

async function makeUser(role: "BUYER" | "AGENT" | "ADMIN", createdAt?: Date) {
  const user = await prisma.user.create({
    data: {
      email: `test-metrics-${role.toLowerCase()}-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Usuario de prueba",
      phone: "0990000000",
      role,
      ...(createdAt ? { createdAt } : {}),
    },
  });
  createdUserIds.push(user.id);
  return user;
}

async function makeBuyerWithRequest(
  operationType: "COMPRAR" | "ALQUILAR",
  status: "BUSCANDO" | "EN_PROCESO" | "PAUSADA" | "CERRADA" = "BUSCANDO",
) {
  const user = await makeUser("BUYER");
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
      contactPreference: "WHATSAPP",
      dataSharingConsent: true,
      maxAgents: 3,
      leadPrice: 0,
      status,
    },
  });
  createdRequestIds.push(request.id);
  return { user, buyerProfile, request };
}

async function makeAgent(credits: number) {
  const user = await makeUser("AGENT");
  const profile = await prisma.agentProfile.create({
    data: { userId: user.id, creditsBalance: credits },
  });
  return { user, profile };
}

after(async () => {
  // RefundAudit tiene onDelete: Restrict a propósito (ver schema.prisma) —
  // hay que borrarla explícitamente antes de la cascada, o el deleteMany
  // de PropertyRequest falla.
  await prisma.refundAudit.deleteMany({
    where: { refundRequest: { leadPurchase: { requestId: { in: createdRequestIds } } } },
  });
  await prisma.propertyRequest.deleteMany({
    where: { id: { in: createdRequestIds } },
  });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

test("separa usuarios registrados por rol (BUYER/AGENT/ADMIN)", async () => {
  const before = await getMarketplaceMetrics();
  await makeUser("BUYER");
  await makeUser("AGENT");
  await makeUser("ADMIN");
  const after = await getMarketplaceMetrics();

  assert.equal(after.users.buyers, before.users.buyers + 1);
  assert.equal(after.users.agents, before.users.agents + 1);
  assert.equal(after.users.admins, before.users.admins + 1);
  assert.equal(after.users.total, before.users.total + 3);
});

test("cuenta solicitudes por operationType (COMPRAR/ALQUILAR)", async () => {
  const before = await getMarketplaceMetrics();
  await makeBuyerWithRequest("COMPRAR");
  await makeBuyerWithRequest("ALQUILAR");
  const after = await getMarketplaceMetrics();

  assert.equal(after.requests.comprar, before.requests.comprar + 1);
  assert.equal(after.requests.alquilar, before.requests.alquilar + 1);
  assert.equal(after.requests.total, before.requests.total + 2);
});

test("agrupa el estado de solicitudes en activas/pausadas/cerradas usando los estados reales de Prisma", async () => {
  const before = await getMarketplaceMetrics();
  await makeBuyerWithRequest("COMPRAR", "BUSCANDO");
  await makeBuyerWithRequest("COMPRAR", "EN_PROCESO");
  await makeBuyerWithRequest("COMPRAR", "PAUSADA");
  await makeBuyerWithRequest("COMPRAR", "CERRADA");
  const after = await getMarketplaceMetrics();

  // BUSCANDO + EN_PROCESO cuentan como "activas" (sección 10 del README:
  // son los dos estados en los que la solicitud sigue buscando agentes).
  assert.equal(after.requests.active, before.requests.active + 2);
  assert.equal(after.requests.paused, before.requests.paused + 1);
  assert.equal(after.requests.closed, before.requests.closed + 1);
});

test("cuenta un lead desbloqueado real (vía purchaseWithCredits, no un insert directo)", async () => {
  const before = await getMarketplaceMetrics();
  const { request } = await makeBuyerWithRequest("COMPRAR");
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);

  await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: request.id,
  });

  const after = await getMarketplaceMetrics();
  assert.equal(after.leads.unlocked, before.leads.unlocked + 1);
  assert.equal(after.agentsActivity.withUnlock, before.agentsActivity.withUnlock + 1);
});

test("leads.unlockedFromProperty solo cuenta desbloqueos con una Property de origen (PR #14)", async () => {
  const before = await getMarketplaceMetrics();
  const { request: requestA } = await makeBuyerWithRequest("COMPRAR");
  const { request: requestB } = await makeBuyerWithRequest("COMPRAR");
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);
  const property = await createProperty(agentProfile.id, {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    title: "Propiedad de prueba para métricas",
    price: 120000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 90,
  });

  // Un desbloqueo CON propiedad de origen y otro SIN ella.
  await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: requestA.id,
    propertyId: property.id,
  });
  await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: requestB.id,
  });

  const after = await getMarketplaceMetrics();
  assert.equal(after.leads.unlocked, before.leads.unlocked + 2);
  assert.equal(after.leads.unlockedFromProperty, before.leads.unlockedFromProperty + 1);
});

test("leads.propertiesShared y leadsWithShare solo cuentan leads con >=1 PropertyShare (PR #15)", async () => {
  const before = await getMarketplaceMetrics();
  const { request: requestA } = await makeBuyerWithRequest("COMPRAR");
  const { request: requestB } = await makeBuyerWithRequest("COMPRAR");
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);
  const property = await createProperty(agentProfile.id, {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    title: "Propiedad de prueba para métricas de share",
    price: 120000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 90,
  });

  const purchaseA = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: requestA.id,
  });
  await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: requestB.id,
  });

  // Solo purchaseA recibe una propiedad compartida.
  await shareProperty(agentProfile.id, purchaseA.id, property.id);

  const after = await getMarketplaceMetrics();
  assert.equal(after.leads.unlocked, before.leads.unlocked + 2);
  assert.equal(after.leads.propertiesShared, before.leads.propertiesShared + 1);
  assert.equal(after.leads.leadsWithShare, before.leads.leadsWithShare + 1);
});

test("créditos vendidos e ingresos solo cuentan compras APPROVED, nunca PENDING ni REJECTED", async () => {
  const before = await getMarketplaceMetrics();
  const { profile: agent1 } = await makeAgent(0);
  const { profile: agent2 } = await makeAgent(0);
  const { profile: agent3 } = await makeAgent(0);

  await prisma.creditPurchaseRequest.create({
    data: { agentId: agent1.id, package: "STARTER", amount: 10, credits: 10, status: "PENDING" },
  });
  await prisma.creditPurchaseRequest.create({
    data: { agentId: agent2.id, package: "PRO", amount: 40, credits: 50, status: "REJECTED" },
  });
  await prisma.creditPurchaseRequest.create({
    data: {
      agentId: agent3.id,
      package: "PREMIUM",
      amount: 75,
      credits: 100,
      status: "APPROVED",
      reviewedAt: new Date(),
    },
  });

  const after = await getMarketplaceMetrics();
  // Solo la APPROVED (paquete Premium: $75 / 100 créditos) debe contarse.
  assert.equal(after.credits.sold, before.credits.sold + 100);
  assert.equal(Number(after.credits.revenue), Number(before.credits.revenue) + 75);
  assert.equal(after.credits.approvedPurchases, before.credits.approvedPurchases + 1);
});

test("actividad reciente: separa correctamente hoy / 7 días / 30 días por fecha real", async () => {
  const before = await getMarketplaceMetrics();

  const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);

  await makeUser("BUYER"); // hoy: debe entrar en los 3 buckets
  await makeUser("BUYER", tenDaysAgo); // dentro de 30 días, fuera de hoy/7 días
  await makeUser("BUYER", fortyDaysAgo); // fuera de los 3 buckets

  const after = await getMarketplaceMetrics();

  assert.equal(after.recentActivity.users.today, before.recentActivity.users.today + 1);
  assert.equal(
    after.recentActivity.users.last7Days,
    before.recentActivity.users.last7Days + 1,
  );
  assert.equal(
    after.recentActivity.users.last30Days,
    before.recentActivity.users.last30Days + 2,
  );
});

test("ecuadorTodayStart usa la medianoche de Ecuador (UTC-5), no la medianoche UTC", () => {
  // 02:00 UTC del 3 de octubre = 21:00 (9pm) del 2 de octubre en Ecuador
  // — todavía "ayer" para Ecuador. La medianoche de Ecuador de ese día
  // (inicio del 2 de octubre en Ecuador) cae a las 05:00 UTC del 2 de
  // octubre. Si el cálculo usara medianoche UTC en vez de Ecuador,
  // devolvería 2026-10-03T00:00:00Z en vez de esto.
  const start = ecuadorTodayStart(new Date("2026-10-03T02:00:00.000Z"));
  assert.equal(start.toISOString(), "2026-10-02T05:00:00.000Z");
});

test("ecuadorTodayStart: a media mañana en Ecuador, hoy ya avanzó de fecha", () => {
  // 12:00 UTC del 3 de octubre = 07:00 (7am) del 3 de octubre en Ecuador
  // — ya es "hoy" (3 de octubre) para Ecuador.
  const start = ecuadorTodayStart(new Date("2026-10-03T12:00:00.000Z"));
  assert.equal(start.toISOString(), "2026-10-03T05:00:00.000Z");
});

// ---------- listRefundRequests() (Etapa 2.1): consulta RefundRequest directamente ----------

async function makeAdmin() {
  return makeUser("ADMIN");
}

// approveRefund/rejectRefund exigen una auditoría completa (Etapa 2) — ver
// el helper equivalente en purchase.test.ts.
const FULL_CHECKLIST: RefundAuditChecklist = {
  reviewedClaimInfo: true,
  reviewedOriginalRequest: true,
  reviewedConversation: true,
  reviewedOperationHistory: true,
  reviewedContactReveal: true,
  reviewedPaymentAndCredits: true,
};
async function completeAuditFor(refundRequestId: string, adminUserId: string) {
  // requestRefund ya crea esta fila atómicamente; upsert por si acaso.
  await prisma.refundAudit.upsert({
    where: { refundRequestId },
    create: { refundRequestId },
    update: {},
  });
  await updateRefundAuditChecklist({ refundRequestId, patch: FULL_CHECKLIST });
  await completeRefundAudit({ refundRequestId, adminUserId });
}

test("listRefundRequests: crea una RefundAudit en blanco para toda solicitud PENDING, sin pisar una ya existente", async () => {
  const { request } = await makeBuyerWithRequest("COMPRAR");
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);
  const purchase = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: request.id,
  });
  const refundRequest = await requestRefund({
    agentProfileId: agentProfile.id,
    agentUserId: agentUser.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
  });

  await listRefundRequests();
  const auditAfterFirstList = await prisma.refundAudit.findUniqueOrThrow({
    where: { refundRequestId: refundRequest.id },
  });
  assert.equal(auditAfterFirstList.reviewedClaimInfo, false);

  // Una segunda llamada (ej. el admin recarga la página) no debe pisar lo
  // que ya se guardó en el checklist.
  await updateRefundAuditChecklist({
    refundRequestId: refundRequest.id,
    patch: { reviewedClaimInfo: true },
  });
  await listRefundRequests();
  const auditAfterSecondList = await prisma.refundAudit.findUniqueOrThrow({
    where: { refundRequestId: refundRequest.id },
  });
  assert.equal(auditAfterSecondList.reviewedClaimInfo, true, "no debe haberse reseteado");
});

test("listRefundRequests: repara un lead legacy en REFUND_REQUESTED sin ningún RefundRequest", async () => {
  const { request } = await makeBuyerWithRequest("COMPRAR");
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);
  const purchase = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: request.id,
  });
  // Simula un lead del flujo viejo (anterior a esta migración): queda en
  // REFUND_REQUESTED sin pasar por requestRefund(), así que nunca se creó
  // ningún RefundRequest para él.
  await prisma.leadPurchase.update({
    where: { id: purchase.id },
    data: { status: "REFUND_REQUESTED", refundRequestedAt: new Date() },
  });

  const results = await listRefundRequests();
  const backfilled = results.find((r) => r.leadPurchaseId === purchase.id);
  assert.ok(backfilled, "el lead huérfano debe aparecer en la lista tras repararse");
  assert.equal(backfilled!.category, "PLATFORM_ERROR");
  assert.equal(backfilled!.status, "PENDING");
  assert.equal(backfilled!.requestedByUserId, agentUser.id);

  const audit = await prisma.refundAudit.findUnique({
    where: { refundRequestId: backfilled!.id },
  });
  assert.ok(audit, "también debe crearse su RefundAudit, para que admin pueda auditarla");

  // Idempotente: una segunda lectura no debe duplicar el backfill.
  await listRefundRequests();
  const allForThisLead = await prisma.refundRequest.findMany({
    where: { leadPurchaseId: purchase.id },
  });
  assert.equal(allForThisLead.length, 1, "no debe crear un segundo RefundRequest para el mismo lead");
});

test("listRefundRequests: una solicitud pendiente aparece con su categoría, motivo y evidencia", async () => {
  const { request, user: buyerUser } = await makeBuyerWithRequest("COMPRAR");
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);
  const purchase = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: request.id,
  });
  await requestRefund({
    agentProfileId: agentProfile.id,
    agentUserId: agentUser.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "El teléfono no corresponde a nadie",
    evidence: "Llamé 3 veces, número inexistente",
  });

  const refunds = await listRefundRequests();
  const row = refunds.find((r) => r.leadPurchaseId === purchase.id);
  assert.ok(row, "la solicitud pendiente debe aparecer en el listado");
  assert.equal(row!.status, "PENDING");
  assert.equal(row!.category, "LEAD_QUALITY");
  assert.equal(row!.reason, "El teléfono no corresponde a nadie");
  assert.equal(row!.evidence, "Llamé 3 veces, número inexistente");
  assert.equal(row!.leadPurchase.agent.user.id, agentUser.id);
  assert.equal(row!.leadPurchase.request.buyer.userId, buyerUser.id);
});

test("listRefundRequests: una reclamación rechazada sigue visible (antes desaparecía con CLOSED)", async () => {
  const { request } = await makeBuyerWithRequest("COMPRAR");
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);
  const purchase = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: request.id,
  });
  const refundRequest = await requestRefund({
    agentProfileId: agentProfile.id,
    agentUserId: agentUser.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Lead duplicado",
  });
  const admin = await makeAdmin();
  await completeAuditFor(refundRequest.id, admin.id);
  await rejectRefund({
    adminUserId: admin.id,
    refundRequestId: refundRequest.id,
    decisionReason: "El lead es válido, no corresponde la devolución",
  });

  const refunds = await listRefundRequests();
  const row = refunds.find((r) => r.id === refundRequest.id);
  assert.ok(row, "una reclamación RECHAZADA debe seguir visible en el listado");
  assert.equal(row!.status, "REJECTED");
  assert.equal(row!.decisionReason, "El lead es válido, no corresponde la devolución");
  assert.equal(row!.decidedBy?.id, admin.id);
});

test("listRefundRequests: varios intentos sobre la misma compra se muestran como registros independientes", async () => {
  const { request } = await makeBuyerWithRequest("COMPRAR");
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);
  const purchase = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: request.id,
  });
  const admin = await makeAdmin();

  const firstAttempt = await requestRefund({
    agentProfileId: agentProfile.id,
    agentUserId: agentUser.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Primer intento, lead duplicado",
  });
  await completeAuditFor(firstAttempt.id, admin.id);
  await rejectRefund({
    adminUserId: admin.id,
    refundRequestId: firstAttempt.id,
    decisionReason: "No parece duplicado",
  });

  const secondAttempt = await requestRefund({
    agentProfileId: agentProfile.id,
    agentUserId: agentUser.id,
    leadPurchaseId: purchase.id,
    category: "PLATFORM_ERROR",
    reason: "Segundo intento, cobro duplicado por error de la plataforma",
  });
  await completeAuditFor(secondAttempt.id, admin.id);
  await approveRefund({
    adminUserId: admin.id,
    refundRequestId: secondAttempt.id,
    decisionReason: "Confirmado, fue un error de cobro",
  });

  const refunds = await listRefundRequests();
  const rowsForThisLead = refunds.filter((r) => r.leadPurchaseId === purchase.id);
  assert.equal(rowsForThisLead.length, 2, "ambos intentos deben aparecer, nunca colapsados en uno");
  const first = rowsForThisLead.find((r) => r.id === firstAttempt.id);
  const second = rowsForThisLead.find((r) => r.id === secondAttempt.id);
  assert.equal(first?.status, "REJECTED");
  assert.equal(first?.category, "LEAD_QUALITY");
  assert.equal(second?.status, "APPROVED");
  assert.equal(second?.category, "PLATFORM_ERROR");
});
