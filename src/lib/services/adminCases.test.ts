// Expediente de un caso de devolución para el administrador. Corre contra la
// base local aislada, sin mocks: cada prueba crea sus propios datos y todo se
// limpia al final.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "crypto";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { purchaseWithCredits, requestRefund } from "./purchase";
import {
  sendPropertyShareMessage,
  sendTextMessageAsAgent,
  sendTextMessageAsBuyer,
  countUnreadMessagesForAgent,
} from "./conversation";
import { createProperty, updateProperty } from "./properties";
import {
  ADMIN_CHAT_VIEWED,
  AdminCaseError,
  encodeCaseCursor,
  getRefundCaseForAdmin,
  parseCaseCursor,
  type CaseCursor,
} from "./adminCases";

const RUN_ID = Date.now().toString(36);
const createdUserIds: string[] = [];
const createdRequestIds: string[] = [];

async function makeUser(role: "BUYER" | "AGENT" | "ADMIN", options: { active?: boolean } = {}) {
  const user = await prisma.user.create({
    data: {
      email: `test-admincase-${role.toLowerCase()}-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: `${role} de prueba ${createdUserIds.length}`,
      phone: "0990000000",
      role,
      active: options.active ?? true,
    },
  });
  createdUserIds.push(user.id);
  return user;
}

// Un caso completo: lead comprado, conversación, solicitud de devolución.
async function makeCase() {
  const agentUser = await makeUser("AGENT");
  const agentProfile = await prisma.agentProfile.create({
    data: { userId: agentUser.id, creditsBalance: 50 },
  });
  const buyerUser = await makeUser("BUYER");
  const buyerProfile = await prisma.buyerProfile.create({
    data: { userId: buyerUser.id, contactConsent: true },
  });
  const request = await prisma.propertyRequest.create({
    data: {
      buyerId: buyerProfile.id,
      operationType: "COMPRAR",
      propertyType: "DEPARTAMENTO",
      provincia: "Pichincha",
      ciudad: "Quito",
      priceMin: 100000,
      priceMax: 150000,
      contactName: buyerUser.name,
      contactPhone: "0991111111",
      contactPreference: "WHATSAPP",
      dataSharingConsent: true,
      maxAgents: 3,
      leadPrice: 0,
    },
  });
  createdRequestIds.push(request.id);
  const purchase = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: request.id,
  });
  return { agentUser, agentProfile, buyerUser, buyerProfile, request, purchase };
}

type Case = Awaited<ReturnType<typeof makeCase>>;

async function openRefund(c: Case) {
  await requestRefund({
    agentProfileId: c.agentProfile.id,
    agentUserId: c.agentUser.id,
    leadPurchaseId: c.purchase.id,
    category: "LEAD_QUALITY",
    reason: "Número incorrecto",
  });
  return prisma.refundRequest.findFirstOrThrow({ where: { leadPurchaseId: c.purchase.id } });
}

function viewsOf(refundRequestId: string) {
  return prisma.auditLog.count({ where: { action: ADMIN_CHAT_VIEWED, entityId: refundRequestId } });
}

after(async () => {
  // RefundAudit tiene onDelete: Restrict a propósito: hay que borrarla antes.
  await prisma.refundAudit.deleteMany({
    where: { refundRequest: { leadPurchase: { requestId: { in: createdRequestIds } } } },
  });
  await prisma.propertyRequest.deleteMany({ where: { id: { in: createdRequestIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

// ---------- Acceso ----------

test("un caso que no existe se rechaza y no deja registro", async () => {
  const admin = await makeUser("ADMIN");
  const missing = randomUUID();
  await assert.rejects(
    getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: missing }),
    AdminCaseError,
  );
  assert.equal(await viewsOf(missing), 0);
});

test("solo se entra por el id de la devolución: el id del lead o de la conversación no sirven", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase(); // con conversación, pero SIN devolución
  const conversation = await prisma.conversation.findUniqueOrThrow({ where: { leadPurchaseId: c.purchase.id } });
  for (const id of [c.purchase.id, conversation.id, c.request.id]) {
    await assert.rejects(getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: id }), AdminCaseError);
    assert.equal(await viewsOf(id), 0);
  }
});

test("solo un administrador activo puede abrir el caso; nadie más, tampoco las partes", async () => {
  const c = await makeCase();
  const refund = await openRefund(c);
  const otherAgent = await makeUser("AGENT");
  const inactiveAdmin = await makeUser("ADMIN", { active: false });
  const outsiders = [c.agentUser.id, c.buyerUser.id, otherAgent.id, inactiveAdmin.id, randomUUID()];
  for (const adminUserId of outsiders) {
    await assert.rejects(
      getRefundCaseForAdmin({ adminUserId, refundRequestId: refund.id }),
      AdminCaseError,
    );
  }
  assert.equal(await viewsOf(refund.id), 0, "un intento rechazado no entrega nada ni se cuenta como consulta");
});

// ---------- Contenido ----------

test("el administrador ve el caso completo: reclamo, partes, conversación, estados y contactos revelados", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const first = await sendTextMessageAsBuyer({
    buyerUserId: c.buyerUser.id,
    buyerProfileId: c.buyerProfile.id,
    leadPurchaseId: c.purchase.id,
    body: "Hola, ¿sigue disponible?",
  });
  const second = await sendTextMessageAsAgent({
    agentUserId: c.agentUser.id,
    agentProfileId: c.agentProfile.id,
    leadPurchaseId: c.purchase.id,
    body: "Sí, claro.",
  });
  // Fechas distintas y fijas: dos envíos seguidos podrían caer en el mismo
  // milisegundo y el orden dejaría de ser determinista.
  await prisma.conversationMessage.update({ where: { id: first.id }, data: { createdAt: new Date(Date.now() - 60_000) } });
  await prisma.conversationMessage.update({ where: { id: second.id }, data: { createdAt: new Date(Date.now() - 30_000) } });
  await prisma.leadStatusHistory.create({
    data: {
      requestId: c.request.id,
      leadPurchaseId: c.purchase.id,
      fromStatus: "PURCHASED",
      toStatus: "CONTACTED",
      reason: "El agente contactó al usuario",
      changedByUserId: c.agentUser.id,
    },
  });
  await prisma.contactRevealEvent.create({
    data: {
      leadPurchaseId: c.purchase.id,
      direction: "BUYER_TO_AGENT",
      method: "PHONE",
      path: "AGENT_INITIATED",
      initiatedByUserId: c.agentUser.id,
      authorizedByUserId: c.agentUser.id,
      revealedByUserId: c.agentUser.id,
      noticeVersion: "v1",
    },
  });
  const refund = await openRefund(c);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });

  assert.equal(data.refund.id, refund.id);
  assert.equal(data.refund.status, "PENDING");
  assert.equal(data.refund.reason, "Número incorrecto");
  assert.equal(data.refund.category, "LEAD_QUALITY");
  assert.equal(data.lead.id, c.purchase.id);
  assert.equal(data.lead.agent.id, c.agentUser.id);
  assert.equal(data.lead.buyer.id, c.buyerUser.id);
  assert.equal(data.lead.request.ciudad, "Quito");

  assert.equal(data.hasConversation, true);
  assert.deepEqual(
    data.messages.map((m) => [m.sender.role, m.body]),
    [
      ["BUYER", "Hola, ¿sigue disponible?"],
      ["AGENT", "Sí, claro."],
    ],
    "en orden cronológico y completos",
  );

  const contacted = data.statusHistory.find((h) => h.toStatus === "CONTACTED");
  assert.ok(contacted);
  assert.equal(contacted.changedBy?.id, c.agentUser.id);
  assert.equal(contacted.reason, "El agente contactó al usuario");

  assert.equal(data.contactReveals.length, 1);
  assert.equal(data.contactReveals[0].method, "PHONE");
  assert.equal(data.contactReveals[0].direction, "BUYER_TO_AGENT");
  assert.equal(data.contactReveals[0].revealedBy.id, c.agentUser.id);
});

test("un caso sin conversación se muestra igual, y también queda registrado", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const refund = await openRefund(c);
  await prisma.conversation.delete({ where: { leadPurchaseId: c.purchase.id } });

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.equal(data.hasConversation, false);
  assert.deepEqual(data.messages, []);
  assert.equal(await viewsOf(refund.id), 1);
});

test("el caso sigue visible con la devolución ya decidida", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const refund = await openRefund(c);
  await prisma.refundRequest.update({
    where: { id: refund.id },
    data: {
      status: "REJECTED",
      decidedAt: new Date(),
      decidedByUserId: admin.id,
      decisionReason: "No hay pruebas suficientes",
    },
  });

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.equal(data.refund.status, "REJECTED");
  assert.equal(data.refund.decisionReason, "No hay pruebas suficientes");
  assert.equal(data.refund.decidedBy?.id, admin.id);
  const entry = await prisma.auditLog.findFirstOrThrow({
    where: { action: ADMIN_CHAT_VIEWED, entityId: refund.id },
  });
  assert.equal((entry.metadata as { refundStatus: string }).refundStatus, "REJECTED");
});

// ---------- Solo lectura ----------

test("mirar el chat no marca nada como leído, ni cambia lo que ven las partes", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  await sendTextMessageAsBuyer({
    buyerUserId: c.buyerUser.id,
    buyerProfileId: c.buyerProfile.id,
    leadPurchaseId: c.purchase.id,
    body: "Mensaje del usuario sin leer",
  });
  await sendTextMessageAsAgent({
    agentUserId: c.agentUser.id,
    agentProfileId: c.agentProfile.id,
    leadPurchaseId: c.purchase.id,
    body: "Mensaje del agente sin leer",
  });
  const refund = await openRefund(c);
  const conversation = await prisma.conversation.findUniqueOrThrow({ where: { leadPurchaseId: c.purchase.id } });
  const unreadBefore = await countUnreadMessagesForAgent(c.agentProfile.id, c.agentUser.id);
  assert.equal(unreadBefore, 1);

  for (let i = 0; i < 3; i++) {
    await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  }

  const rows = await prisma.conversationMessage.findMany({ where: { conversationId: conversation.id } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((m) => m.readAt === null), "ningún mensaje se marcó como leído");
  assert.equal(await countUnreadMessagesForAgent(c.agentProfile.id, c.agentUser.id), unreadBefore);
});

test("no escribe nada salvo el registro del propio acceso", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  await sendTextMessageAsBuyer({
    buyerUserId: c.buyerUser.id,
    buyerProfileId: c.buyerProfile.id,
    leadPurchaseId: c.purchase.id,
    body: "Un mensaje",
  });
  const refund = await openRefund(c);
  const snapshot = async () => {
    const [lead, request, conversation, messages, agent, history, reveals, audits] = await Promise.all([
      prisma.leadPurchase.findUniqueOrThrow({ where: { id: c.purchase.id } }),
      prisma.refundRequest.findUniqueOrThrow({ where: { id: refund.id } }),
      prisma.conversation.findUniqueOrThrow({ where: { leadPurchaseId: c.purchase.id } }),
      prisma.conversationMessage.findMany({ where: { conversation: { leadPurchaseId: c.purchase.id } } }),
      prisma.agentProfile.findUniqueOrThrow({ where: { id: c.agentProfile.id } }),
      prisma.leadStatusHistory.count({ where: { leadPurchaseId: c.purchase.id } }),
      prisma.contactRevealEvent.count({ where: { leadPurchaseId: c.purchase.id } }),
      prisma.refundAudit.findUniqueOrThrow({ where: { refundRequestId: refund.id } }),
    ]);
    return JSON.stringify({ lead, request, conversation, messages, agent, history, reveals, audits });
  };

  const before = await snapshot();
  await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.equal(await snapshot(), before);
  assert.equal(await viewsOf(refund.id), 1);
});

// ---------- Registro de accesos ----------

test("cada consulta deja un registro con quién, qué caso y cuántos mensajes, sin su texto", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const secret = `SECRETO-${RUN_ID}`;
  await sendTextMessageAsBuyer({
    buyerUserId: c.buyerUser.id,
    buyerProfileId: c.buyerProfile.id,
    leadPurchaseId: c.purchase.id,
    body: `Contenido privado ${secret}`,
  });
  const refund = await openRefund(c);

  for (let i = 0; i < 3; i++) {
    await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  }

  const entries = await prisma.auditLog.findMany({
    where: { action: ADMIN_CHAT_VIEWED, entityId: refund.id },
  });
  assert.equal(entries.length, 3, "una por consulta");
  for (const entry of entries) {
    assert.equal(entry.userId, admin.id);
    assert.equal(entry.entityType, "RefundRequest");
    assert.deepEqual(entry.metadata, {
      leadPurchaseId: c.purchase.id,
      refundStatus: "PENDING",
      scope: "latest",
      messageCount: 1,
    });
    assert.ok(!JSON.stringify(entry).includes(secret), "el registro no guarda el texto de los mensajes");
  }
});

// ---------- Paginación ----------

async function seedMessages(c: Case, total: number) {
  const conversation = await prisma.conversation.findUniqueOrThrow({ where: { leadPurchaseId: c.purchase.id } });
  const start = Date.now() - 24 * 60 * 60 * 1000;
  await prisma.conversationMessage.createMany({
    data: Array.from({ length: total }, (_, i) => ({
      id: randomUUID(),
      conversationId: conversation.id,
      senderUserId: i % 2 === 0 ? c.agentUser.id : c.buyerUser.id,
      type: "TEXT" as const,
      body: `Mensaje ${i}`,
      // Los mensajes van de dos en dos con la MISMA fecha: el desempate por id
      // es lo que evita perder o repetir mensajes entre páginas.
      createdAt: new Date(start + Math.floor(i / 2) * 1000),
    })),
  });
  return conversation;
}

test("la paginación recorre toda la conversación, en orden, sin perder ni repetir mensajes", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const conversation = await seedMessages(c, 120);
  const refund = await openRefund(c);

  const pages: string[][] = [];
  let cursor: CaseCursor | null = null;
  do {
    const data: Awaited<ReturnType<typeof getRefundCaseForAdmin>> = await getRefundCaseForAdmin({
      adminUserId: admin.id,
      refundRequestId: refund.id,
      cursor,
      limit: 50,
    });
    pages.unshift(data.messages.map((m) => m.id));
    cursor = data.olderCursor ? parseCaseCursor(encodeCaseCursor(data.olderCursor)) : null;
  } while (cursor);

  assert.deepEqual(pages.map((p) => p.length), [20, 50, 50]);
  const seen = pages.flat();
  assert.equal(new Set(seen).size, 120, "sin repetidos");

  const all = await prisma.conversationMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  assert.deepEqual(seen, all.map((m) => m.id), "todos, en orden cronológico");

  const entries = await prisma.auditLog.findMany({
    where: { action: ADMIN_CHAT_VIEWED, entityId: refund.id },
    orderBy: { createdAt: "asc" },
  });
  assert.deepEqual(
    entries.map((e) => (e.metadata as { scope: string }).scope),
    ["latest", "older", "older"],
    "cada página consultada se registra",
  );
});

test("una posición tomada de otra conversación no deja ver mensajes de esa otra conversación", async () => {
  const admin = await makeUser("ADMIN");
  const mine = await makeCase();
  const other = await makeCase();
  await seedMessages(mine, 10);
  const otherConversation = await seedMessages(other, 10);
  const refund = await openRefund(mine);
  const foreign = await prisma.conversationMessage.findFirstOrThrow({
    where: { conversationId: otherConversation.id },
    orderBy: { createdAt: "desc" },
  });

  const data = await getRefundCaseForAdmin({
    adminUserId: admin.id,
    refundRequestId: refund.id,
    cursor: { createdAt: foreign.createdAt, id: foreign.id },
  });
  assert.ok(data.messages.length > 0);
  assert.ok(data.messages.every((m) => m.conversationId !== otherConversation.id));
});

test("la posición se valida: lo que no tenga el formato esperado se rechaza", () => {
  assert.equal(parseCaseCursor(undefined), null);
  assert.equal(parseCaseCursor(""), null);
  const id = randomUUID();
  const parsed = parseCaseCursor(`1700000000000_${id}`);
  assert.equal(parsed?.id, id);
  assert.equal(parsed?.createdAt.getTime(), 1700000000000);
  for (const bad of ["x", "123", "abc_def", `-5_${id}`, `1.5_${id}`, `99999999999999999999_${id}`, `123_${id}; DROP TABLE x`, `123_`]) {
    assert.throws(() => parseCaseCursor(bad), AdminCaseError, bad);
  }
  const cursor = { createdAt: new Date(1700000000123), id };
  assert.deepEqual(parseCaseCursor(encodeCaseCursor(cursor)), cursor);
});

// ---------- Integridad: dónde se pidió la devolución y propiedades que cambiaron ----------

async function setCreatedAt(messageId: string, createdAt: Date) {
  await prisma.conversationMessage.update({ where: { id: messageId }, data: { createdAt } });
}

function sendAs(c: Case, who: "agent" | "buyer", body: string) {
  return who === "agent"
    ? sendTextMessageAsAgent({
        agentUserId: c.agentUser.id,
        agentProfileId: c.agentProfile.id,
        leadPurchaseId: c.purchase.id,
        body,
      })
    : sendTextMessageAsBuyer({
        buyerUserId: c.buyerUser.id,
        buyerProfileId: c.buyerProfile.id,
        leadPurchaseId: c.purchase.id,
        body,
      });
}

test("la conversación marca dónde se pidió la devolución, con el recuento de lo posterior", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const antes = await sendAs(c, "buyer", "Antes de pedir la devolución");
  const despues1 = await sendAs(c, "agent", "Después, primero");
  const despues2 = await sendAs(c, "buyer", "Después, segundo");
  const refund = await openRefund(c);
  const t = refund.requestedAt.getTime();
  await setCreatedAt(antes.id, new Date(t - 60_000));
  await setCreatedAt(despues1.id, new Date(t + 30_000));
  await setCreatedAt(despues2.id, new Date(t + 60_000));

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.deepEqual(data.messages.map((m) => m.id), [antes.id, despues1.id, despues2.id]);
  assert.equal(data.refundMarker.beforeMessageId, despues1.id, "la marca va justo antes del primer mensaje posterior");
  assert.equal(data.refundMarker.atEnd, false);
  assert.equal(data.refundMarker.messagesAfterRequest, 2);
});

test("sin mensajes posteriores la marca va al final, y solo en la página más reciente", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const ids = [
    (await sendAs(c, "buyer", "Uno")).id,
    (await sendAs(c, "agent", "Dos")).id,
    (await sendAs(c, "buyer", "Tres")).id,
  ];
  const refund = await openRefund(c);
  const t = refund.requestedAt.getTime();
  for (const [i, id] of ids.entries()) await setCreatedAt(id, new Date(t - (3 - i) * 1000));

  const latest = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id, limit: 2 });
  assert.deepEqual(latest.refundMarker, { beforeMessageId: null, atEnd: true, messagesAfterRequest: 0 });
  assert.ok(latest.olderCursor, "queda una página anterior");

  const older = await getRefundCaseForAdmin({
    adminUserId: admin.id,
    refundRequestId: refund.id,
    limit: 2,
    cursor: latest.olderCursor,
  });
  assert.equal(older.refundMarker.atEnd, false, "en una página anterior no se repite la marca final");
});

test("si todo es posterior a la solicitud, la marca queda en la página que contiene el primer mensaje", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  await seedMessages(c, 120); // desde hace 24 h, de a dos con la misma fecha
  const refund = await openRefund(c);
  const first = await prisma.conversationMessage.findFirstOrThrow({
    where: { conversation: { leadPurchaseId: c.purchase.id } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  await prisma.refundRequest.update({
    where: { id: refund.id },
    data: { requestedAt: new Date(first.createdAt.getTime() - 1000) },
  });

  const pageHasMarker: boolean[] = [];
  let cursor: CaseCursor | null = null;
  let lastData: Awaited<ReturnType<typeof getRefundCaseForAdmin>> | null = null;
  do {
    const data: Awaited<ReturnType<typeof getRefundCaseForAdmin>> = await getRefundCaseForAdmin({
      adminUserId: admin.id,
      refundRequestId: refund.id,
      cursor,
      limit: 50,
    });
    assert.equal(data.refundMarker.atEnd, false);
    assert.equal(data.refundMarker.messagesAfterRequest, 120);
    pageHasMarker.push(data.messages.some((m) => m.id === data.refundMarker.beforeMessageId));
    lastData = data;
    cursor = data.olderCursor ? parseCaseCursor(encodeCaseCursor(data.olderCursor)) : null;
  } while (cursor);

  assert.deepEqual(pageHasMarker, [false, false, true], "solo la página más antigua trae el primer mensaje");
  assert.equal(lastData!.messages[0].id, first.id);
  assert.equal(lastData!.refundMarker.beforeMessageId, first.id);
});

async function shareOne(c: Case) {
  const property = await createProperty(c.agentProfile.id, {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    title: "Departamento original",
    price: 120000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 90,
  });
  await new Promise((r) => setTimeout(r, 20)); // la fecha del mensaje queda claramente después de crearla
  const message = await sendPropertyShareMessage({
    agentUserId: c.agentUser.id,
    agentProfileId: c.agentProfile.id,
    leadPurchaseId: c.purchase.id,
    propertyId: property.id,
  });
  await new Promise((r) => setTimeout(r, 20));
  return { property, message };
}

test("una propiedad compartida que no cambió no lleva aviso", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { message } = await shareOne(c);
  await sendAs(c, "buyer", "Gracias");
  const refund = await openRefund(c);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.ok(data.messages.length >= 2);
  for (const m of data.messages) assert.equal(m.propertyModifiedAfterShareAt, null, "ni el mensaje de texto ni el de la propiedad");
  assert.ok(data.messages.some((m) => m.id === message.id));
});

test("si el agente edita una propiedad después de compartirla, el administrador ve la fecha del cambio", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c);
  const refund = await openRefund(c);

  const edited = await updateProperty(c.agentProfile.id, property.id, {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    title: "Departamento distinto",
    price: 90000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 90,
  });

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  const shown = data.messages.find((m) => m.id === message.id)!;
  assert.equal(shown.propertyModifiedAfterShareAt?.getTime(), edited.updatedAt.getTime());
  assert.ok(shown.propertyModifiedAfterShareAt!.getTime() > shown.createdAt.getTime());
});

test("pausar la propiedad después de compartirla también se avisa", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c);
  const refund = await openRefund(c);
  await prisma.property.update({ where: { id: property.id }, data: { status: "PAUSADA" } });

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.ok(data.messages.find((m) => m.id === message.id)!.propertyModifiedAfterShareAt);
});

test("el comentario que el agente escribe al compartir una propiedad llega al administrador", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const property = await createProperty(c.agentProfile.id, {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    title: "Departamento con comentario",
    price: 120000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 90,
  });
  const message = await sendPropertyShareMessage({
    agentUserId: c.agentUser.id,
    agentProfileId: c.agentProfile.id,
    leadPurchaseId: c.purchase.id,
    propertyId: property.id,
    body: "Esta tiene 3 habitaciones.",
  });
  const refund = await openRefund(c);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  const shown = data.messages.find((m) => m.id === message.id)!;
  assert.equal(shown.type, "PROPERTY_SHARE");
  assert.equal(shown.body, "Esta tiene 3 habitaciones.");
});
