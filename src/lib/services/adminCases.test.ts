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
  listMessagesForAgent,
  listMessagesForBuyer,
  pollMessagesForAgent,
  pollMessagesForBuyer,
  sendPropertyShareMessage,
  sendTextMessageAsAgent,
  sendTextMessageAsBuyer,
  countUnreadMessagesForAgent,
} from "./conversation";
import { createProperty, updateProperty } from "./properties";
import { shareProperty } from "./propertyShares";
import { addPropertyImages, retirePropertyImage } from "./propertyImages";
import { Prisma } from "@/generated/prisma/client";
import { parsePropertySnapshot } from "@/lib/propertySnapshot";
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

  // Datos del comprador para el administrador: cuenta, lo escrito en la solicitud e historial.
  const buyer = data.lead.buyer;
  assert.equal(buyer.email, c.buyerUser.email);
  assert.equal(buyer.phone, "0990000000");
  assert.equal(buyer.active, true);
  assert.equal(buyer.createdAt.getTime(), c.buyerUser.createdAt.getTime());
  assert.equal(buyer.requestContact.name, c.buyerUser.name);
  assert.equal(buyer.requestContact.phone, "0991111111");
  assert.equal(buyer.requestContact.email, null);
  assert.equal(buyer.requestContact.preference, "WHATSAPP");
  assert.equal(buyer.requestContact.publishedAt.getTime(), c.request.createdAt.getTime());
  assert.deepEqual(buyer.history, { requests: 1, leadsSold: 1, refunds: 1, refundsApproved: 0 });
  assert.equal("passwordHash" in buyer, false, "nunca viaja la contraseña");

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
  assert.equal(contacted.reason, "Primer mensaje del agente", "el primer mensaje del agente pasó el lead a «Contactada» solo");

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

const BASE_PROPERTY = {
  operationType: "COMPRAR",
  propertyType: "DEPARTAMENTO",
  title: "Departamento original",
  price: 120000,
  provincia: "Pichincha",
  ciudad: "Quito",
  squareMeters: 90,
} as const;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Comparte una propiedad nueva. Con `legacy` borra la copia del mensaje: así
// queda como los mensajes anteriores a que se guardaran copias.
async function shareOne(c: Case, options: { legacy?: boolean; photos?: number } = {}) {
  const property = await createProperty(c.agentProfile.id, BASE_PROPERTY);
  for (let i = 0; i < (options.photos ?? 0); i++) {
    await prisma.propertyImage.create({
      data: { propertyId: property.id, data: Buffer.from(`foto-${i}`), mimeType: "image/png", isPrimary: i === 0, sortOrder: i },
    });
  }
  await sleep(20); // la fecha del mensaje queda claramente después de crearla
  const message = await sendPropertyShareMessage({
    agentUserId: c.agentUser.id,
    agentProfileId: c.agentProfile.id,
    leadPurchaseId: c.purchase.id,
    propertyId: property.id,
  });
  if (options.legacy) {
    await prisma.conversationMessage.update({ where: { id: message.id }, data: { propertySnapshot: Prisma.DbNull } });
  }
  await sleep(20);
  return { property, message };
}

const EDITED = { ...BASE_PROPERTY, title: "Departamento distinto", price: 90000 };

test("sin copia: una propiedad compartida que no cambió no lleva aviso", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { message } = await shareOne(c, { legacy: true });
  await sendAs(c, "buyer", "Gracias");
  const refund = await openRefund(c);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.ok(data.messages.length >= 2);
  for (const m of data.messages) assert.equal(m.propertyModifiedAfterShareAt, null, "ni el mensaje de texto ni el de la propiedad");
  assert.ok(data.messages.some((m) => m.id === message.id));
});

test("sin copia: si el agente edita la propiedad después de compartirla, el administrador ve la fecha del cambio", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c, { legacy: true });
  const refund = await openRefund(c);

  const edited = await updateProperty(c.agentProfile.id, property.id, EDITED);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  const shown = data.messages.find((m) => m.id === message.id)!;
  assert.equal(shown.propertyModifiedAfterShareAt?.getTime(), edited.updatedAt.getTime());
  assert.ok(shown.propertyModifiedAfterShareAt!.getTime() > shown.createdAt.getTime());
});

test("sin copia: pausar la propiedad después de compartirla también se avisa", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c, { legacy: true });
  const refund = await openRefund(c);
  await prisma.property.update({ where: { id: property.id }, data: { status: "PAUSADA" } });

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.ok(data.messages.find((m) => m.id === message.id)!.propertyModifiedAfterShareAt);
});

// ---------- Integridad: copia de la propiedad al compartirla ----------

async function shownShare(c: Case, adminId: string, refundId: string, messageId: string) {
  const data = await getRefundCaseForAdmin({ adminUserId: adminId, refundRequestId: refundId });
  return data.messages.find((m) => m.id === messageId)!;
}

test("al compartir una propiedad el mensaje guarda una copia con los datos de ese momento", async () => {
  const c = await makeCase();
  const { property, message } = await shareOne(c, { photos: 2 });

  const stored = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } });
  const snap = parsePropertySnapshot(stored.propertySnapshot);
  assert.ok(snap, "la copia existe y tiene la forma esperada");
  assert.equal(snap.propertyId, property.id);
  assert.equal(snap.title, "Departamento original");
  assert.equal(snap.price, "120000.00");
  assert.equal(snap.status, "DISPONIBLE");
  assert.equal(snap.ciudad, "Quito");
  assert.equal(snap.photoCount, 2);
  assert.ok(snap.primaryPhotoId);
  assert.ok(Math.abs(new Date(snap.capturedAt).getTime() - stored.createdAt.getTime()) < 5000, "se tomó al crear el mensaje");
});

test("los mensajes de texto no llevan copia", async () => {
  const c = await makeCase();
  const text = await sendAs(c, "buyer", "Hola");
  const stored = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: text.id } });
  assert.equal(stored.propertySnapshot, null);
});

test("la copia guardada no cambia cuando el agente edita la propiedad", async () => {
  const c = await makeCase();
  const { property, message } = await shareOne(c);
  const before = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } });

  await updateProperty(c.agentProfile.id, property.id, EDITED);
  await prisma.property.update({ where: { id: property.id }, data: { status: "CERRADA" } });

  const after = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } });
  assert.deepEqual(after.propertySnapshot, before.propertySnapshot);
});

test("el administrador ve la propiedad como se compartió y qué cambió después", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c);
  const refund = await openRefund(c);

  // Sin editar: la copia, sin diferencias ni aviso.
  let shown = await shownShare(c, admin.id, refund.id, message.id);
  assert.equal(shown.sharedProperty?.source, "snapshot");
  assert.equal(shown.sharedProperty?.title, "Departamento original");
  assert.deepEqual(shown.sharedProperty?.changes, []);
  assert.equal(shown.propertyModifiedAfterShareAt, null);

  // El agente la edita y la pausa: el administrador sigue viendo lo compartido.
  await updateProperty(c.agentProfile.id, property.id, EDITED);
  await prisma.property.update({ where: { id: property.id }, data: { status: "PAUSADA" } });

  shown = await shownShare(c, admin.id, refund.id, message.id);
  assert.equal(shown.sharedProperty?.source, "snapshot");
  assert.equal(shown.sharedProperty?.title, "Departamento original", "no se ve el título nuevo");
  assert.equal(shown.sharedProperty?.price, "120000.00", "no se ve el precio nuevo");
  assert.deepEqual(
    shown.sharedProperty?.changes.map((x) => x.label),
    ["Título", "Precio", "Estado"],
  );
  assert.equal(shown.sharedProperty?.propertyGone, false);
});

test("borrar una foto después de compartir se detecta", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c, { photos: 3 });
  const refund = await openRefund(c);
  const victim = await prisma.propertyImage.findFirstOrThrow({ where: { propertyId: property.id, isPrimary: false } });
  await prisma.propertyImage.delete({ where: { id: victim.id } });

  const shown = await shownShare(c, admin.id, refund.id, message.id);
  assert.deepEqual(shown.sharedProperty?.changes, [{ label: "Fotos", before: "3", after: "2 (1 retirada)" }]);
});

// ---------- Fotos de lo que se compartió ----------

test("el administrador ve las fotos que se compartieron, en el orden en que se compartieron", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c, { photos: 3 });
  const refund = await openRefund(c);
  const ids = (
    await prisma.propertyImage.findMany({ where: { propertyId: property.id }, orderBy: { sortOrder: "asc" }, select: { id: true } })
  ).map((i) => i.id);

  const photos = (await shownShare(c, admin.id, refund.id, message.id)).sharedProperty?.photos;
  assert.ok(photos);
  assert.deepEqual(photos.original?.map((p) => p.id), ids);
  assert.ok(photos.original?.every((p) => p.stored && p.retiredAt === null));
  assert.equal(photos.originalCount, 3);
  assert.deepEqual(photos.addedAfter, []);
});

test("una foto que el agente retiró después de compartir sigue a la vista, con la fecha en que la quitó", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c, { photos: 3 });
  const victim = await prisma.propertyImage.findFirstOrThrow({ where: { propertyId: property.id, isPrimary: false } });
  await retirePropertyImage(c.agentProfile.id, property.id, victim.id);
  const refund = await openRefund(c);

  const shown = await shownShare(c, admin.id, refund.id, message.id);
  const original = shown.sharedProperty?.photos?.original;
  assert.equal(original?.length, 3, "las tres fotos originales siguen en la lista");
  const retired = original?.find((p) => p.id === victim.id);
  assert.ok(retired?.stored, "el archivo se conserva");
  assert.ok(retired?.retiredAt instanceof Date, "y se sabe cuándo se quitó");
  assert.equal(original?.filter((p) => p.retiredAt !== null).length, 1, "solo esa está marcada");
  assert.deepEqual(shown.sharedProperty?.changes, [{ label: "Fotos", before: "3", after: "2 (1 retirada)" }]);
});

test("reemplazar una foto después de pedir la devolución deja visible la original y marca la nueva", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c, { photos: 2 });
  const refund = await openRefund(c);
  const original = await prisma.propertyImage.findFirstOrThrow({ where: { propertyId: property.id, isPrimary: false } });

  await retirePropertyImage(c.agentProfile.id, property.id, original.id);
  const [added] = await addPropertyImages(c.agentProfile.id, property.id, [
    { data: new Uint8Array([9, 9, 9]), mimeType: "image/png" },
  ]);

  const shown = await shownShare(c, admin.id, refund.id, message.id);
  const photos = shown.sharedProperty?.photos;
  assert.ok(photos?.original?.some((p) => p.id === original.id && p.stored && p.retiredAt), "la original sigue a la vista");
  assert.ok(!photos?.original?.some((p) => p.id === added.id), "la nueva no se hace pasar por original");
  assert.deepEqual(photos?.addedAfter, [added.id], "y la nueva figura como agregada después");
  assert.deepEqual(shown.sharedProperty?.changes, [{ label: "Fotos", before: "2", after: "2 (1 retirada, 1 nueva)" }]);
});

test("una foto cuyo archivo ya no existe figura como no conservada, sin romper el caso", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c, { photos: 2 });
  const refund = await openRefund(c);
  const gone = await prisma.propertyImage.findFirstOrThrow({ where: { propertyId: property.id, isPrimary: false } });
  await prisma.propertyImage.delete({ where: { id: gone.id } });

  const original = (await shownShare(c, admin.id, refund.id, message.id)).sharedProperty?.photos?.original;
  assert.equal(original?.length, 2);
  assert.deepEqual(original?.map((p) => p.stored).sort(), [false, true]);
});

test("una copia de la versión 1 (sin lista de fotos) solo dice cuántas había", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { message } = await shareOne(c, { photos: 2 });
  const stored = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } });
  const { photoIds: _lista, ...rest } = stored.propertySnapshot as Record<string, unknown>;
  await prisma.conversationMessage.update({
    where: { id: message.id },
    data: { propertySnapshot: { ...rest, version: 1 } as Prisma.InputJsonValue },
  });
  const refund = await openRefund(c);

  const photos = (await shownShare(c, admin.id, refund.id, message.id)).sharedProperty?.photos;
  assert.equal(photos?.original, null);
  assert.equal(photos?.originalCount, 2);
  assert.deepEqual(photos?.addedAfter, []);
});

test("un mensaje sin copia no trae fotos originales", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { message } = await shareOne(c, { legacy: true, photos: 1 });
  const refund = await openRefund(c);

  const shown = await shownShare(c, admin.id, refund.id, message.id);
  assert.equal(shown.sharedProperty?.source, "current");
  assert.equal(shown.sharedProperty?.photos, null);
});

test("reenviar la misma propiedad no crea otro mensaje: el caso sigue mostrando lo que se compartió la primera vez", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message: first } = await shareOne(c);
  await updateProperty(c.agentProfile.id, property.id, EDITED);
  await sleep(20);
  const again = await sendPropertyShareMessage({
    agentUserId: c.agentUser.id,
    agentProfileId: c.agentProfile.id,
    leadPurchaseId: c.purchase.id,
    propertyId: property.id,
  });
  assert.equal(again.id, first.id, "el reenvío devuelve el mensaje que ya existía");
  const refund = await openRefund(c);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.equal(data.messages.filter((m) => m.type === "PROPERTY_SHARE").length, 1, "un solo mensaje de esa propiedad");
  const a = await shownShare(c, admin.id, refund.id, first.id);
  assert.equal(a.sharedProperty?.title, "Departamento original", "conserva lo que se compartió entonces, no lo de hoy");
  assert.deepEqual(a.sharedProperty?.changes.map((x) => x.label), ["Título", "Precio"]);
});

test("si la propiedad se borró, la copia sigue a la vista", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, message } = await shareOne(c);
  const refund = await openRefund(c);
  await prisma.property.delete({ where: { id: property.id } });

  const shown = await shownShare(c, admin.id, refund.id, message.id);
  assert.equal(shown.sharedProperty?.source, "snapshot");
  assert.equal(shown.sharedProperty?.title, "Departamento original");
  assert.equal(shown.sharedProperty?.propertyGone, true);
});

test("un mensaje anterior a las copias se muestra con los datos de hoy y se identifica como tal", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { message } = await shareOne(c, { legacy: true });
  const refund = await openRefund(c);

  const shown = await shownShare(c, admin.id, refund.id, message.id);
  assert.equal(shown.sharedProperty?.source, "current");
  assert.equal(shown.sharedProperty?.capturedAt, null);
  assert.equal(shown.sharedProperty?.title, "Departamento original");
});

test("una copia ilegible se trata como mensaje sin copia, sin romper la pantalla", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { message } = await shareOne(c);
  await prisma.conversationMessage.update({
    where: { id: message.id },
    data: { propertySnapshot: { version: 99, algo: "raro" } },
  });
  const refund = await openRefund(c);

  const shown = await shownShare(c, admin.id, refund.id, message.id);
  assert.equal(shown.sharedProperty?.source, "current");
});

test("la copia no sale hacia las partes: ni al enviar, ni al listar, ni al sondear", async () => {
  const c = await makeCase();
  const { property, message } = await shareOne(c, { photos: 1 });

  assert.equal("propertySnapshot" in message, false, "lo que recibe el agente al compartir");

  const agentPage = await listMessagesForAgent(c.agentProfile.id, c.purchase.id);
  const buyerPage = await listMessagesForBuyer(c.buyerProfile.id, c.purchase.id);
  for (const page of [agentPage, buyerPage]) {
    assert.ok(page.messages.length > 0);
    for (const m of page.messages) assert.equal("propertySnapshot" in m, false);
  }

  const after = { createdAt: new Date(message.createdAt.getTime() - 1000), id: "00000000-0000-0000-0000-000000000000" };
  for (const polled of [
    await pollMessagesForAgent(c.agentProfile.id, c.agentUser.id, c.purchase.id, after),
    await pollMessagesForBuyer(c.buyerProfile.id, c.buyerUser.id, c.purchase.id, after),
  ]) {
    assert.ok(polled.messages.some((m) => m.id === message.id));
    for (const m of polled.messages) assert.equal("propertySnapshot" in m, false);
  }
  assert.ok(property.id);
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

// ---------- Propiedades compartidas sin mensaje en el chat ----------
//
// Se compartieron antes de que el envío dejara mensaje y copia (el registro de
// «compartida» existe, el mensaje no). Se simulan con shareProperty a secas.

async function shareWithoutMessage(c: Case) {
  const property = await createProperty(c.agentProfile.id, BASE_PROPERTY);
  await sleep(20);
  const share = await shareProperty(c.agentProfile.id, c.purchase.id, property.id);
  await sleep(20);
  return { property, share };
}

test("una propiedad compartida sin mensaje en el chat aparece aparte, con los datos de hoy", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { share } = await shareWithoutMessage(c);
  const refund = await openRefund(c);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.equal(data.sharesWithoutMessage.length, 1);
  const shown = data.sharesWithoutMessage[0];
  assert.equal(shown.id, share.id);
  assert.equal(shown.title, "Departamento original");
  assert.equal(shown.price, "120000.00");
  assert.equal(shown.ciudad, "Quito");
  assert.equal(shown.propertyGone, false);
  assert.equal(shown.modifiedAfterShareAt, null, "no cambió desde que se compartió");
  assert.equal(shown.sentAt.getTime(), share.sentAt.getTime());
});

test("si la propiedad se editó después de compartirse, se avisa con la fecha del cambio", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property, share } = await shareWithoutMessage(c);
  const refund = await openRefund(c);

  const edited = await updateProperty(c.agentProfile.id, property.id, EDITED);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  const shown = data.sharesWithoutMessage[0];
  assert.equal(shown.title, "Departamento distinto", "se muestran los datos de hoy");
  assert.equal(shown.modifiedAfterShareAt?.getTime(), edited.updatedAt.getTime());
  assert.ok(shown.modifiedAfterShareAt!.getTime() > share.sentAt.getTime());
});

test("una propiedad compartida con mensaje en el chat no se repite en esa sección", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  await shareOne(c);
  const refund = await openRefund(c);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.deepEqual(data.sharesWithoutMessage, []);
});

test("si la propiedad compartida sin mensaje se borró, figura como inexistente", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const { property } = await shareWithoutMessage(c);
  const refund = await openRefund(c);
  await prisma.property.delete({ where: { id: property.id } });

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  const shown = data.sharesWithoutMessage[0];
  assert.equal(shown.propertyGone, true);
  assert.equal(shown.title, null);
  assert.equal(shown.price, null);
  assert.equal(shown.modifiedAfterShareAt, null);
});

test("solo salen las propiedades compartidas de este caso, no las de otros leads", async () => {
  const admin = await makeUser("ADMIN");
  const mine = await makeCase();
  const other = await makeCase();
  await shareWithoutMessage(other);
  const refund = await openRefund(mine);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.deepEqual(data.sharesWithoutMessage, []);
});

// ---------- Línea de tiempo del caso ----------

const HOUR_MS = 60 * 60 * 1000;

test("la línea de tiempo cuenta quién escribió primero, cuándo se leyó y cuándo se vio el contacto", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  // Todo se cuenta desde la hora de la compra, para no depender del reloj.
  const base = c.purchase.purchasedAt.getTime();
  const at = (h: number) => new Date(base + h * HOUR_MS);

  const a1 = await sendTextMessageAsAgent({
    agentUserId: c.agentUser.id,
    agentProfileId: c.agentProfile.id,
    leadPurchaseId: c.purchase.id,
    body: "Hola, soy tu agente.",
  });
  const b1 = await sendTextMessageAsBuyer({
    buyerUserId: c.buyerUser.id,
    buyerProfileId: c.buyerProfile.id,
    leadPurchaseId: c.purchase.id,
    body: "Hola, buenas tardes.",
  });
  const a2 = await sendTextMessageAsAgent({
    agentUserId: c.agentUser.id,
    agentProfileId: c.agentProfile.id,
    leadPurchaseId: c.purchase.id,
    body: "¿Qué zona prefieres?",
  });
  // Fechas fijas: el agente escribe a la hora 1; el comprador abre el chat a la 3
  // y responde a la 4; el agente vuelve a escribir a la 5.
  await prisma.conversationMessage.update({ where: { id: a1.id }, data: { createdAt: at(1), readAt: at(3) } });
  await prisma.conversationMessage.update({ where: { id: b1.id }, data: { createdAt: at(4) } });
  await prisma.conversationMessage.update({ where: { id: a2.id }, data: { createdAt: at(5), readAt: at(9) } });
  await prisma.leadPurchase.update({
    where: { id: c.purchase.id },
    data: { status: "CONTACTED", contactedAt: at(0.5) },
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
      revealedAt: at(2),
    },
  });
  const refund = await openRefund(c);
  await prisma.refundRequest.update({ where: { id: refund.id }, data: { requestedAt: at(10) } });

  const { timeline } = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });

  assert.deepEqual(
    timeline.events.map((e) => e.key),
    [
      "purchased",
      "contacted-mark",
      "agent-first-message",
      "agent-saw-contact",
      "buyer-first-read",
      "buyer-first-message",
      "refund-requested",
    ],
  );
  const when = (key: string) => timeline.events.find((e) => e.key === key)?.at.getTime();
  assert.equal(when("agent-first-message"), at(1).getTime());
  assert.equal(when("buyer-first-read"), at(3).getTime(), "la primera lectura, no la última");
  assert.equal(when("buyer-first-message"), at(4).getTime());
  assert.ok(timeline.findings.includes("Pasaron 9 h entre el primer mensaje del agente y la solicitud de devolución."));
  assert.ok(timeline.findings.some((f) => f.includes("abrió la conversación 2 h después")));
  assert.ok(timeline.findings.some((f) => f.includes("escribió su primer mensaje 3 h después") && f.includes("1 mensaje en total")));
  assert.ok(
    timeline.findings.some((f) => f.includes("1 h después de su primer mensaje") && f.includes("todavía no había escrito")),
    "vio el contacto 1 h después de escribir y antes de que el comprador respondiera",
  );
});

test("la línea de tiempo de un caso sin mensajes dice que el agente no escribió ni vio el contacto", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const refund = await openRefund(c);

  const data = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.deepEqual(data.timeline.events.map((e) => e.key), ["purchased", "refund-requested"]);
  assert.ok(data.timeline.findings.includes("El agente no escribió nunca en el chat."));
  assert.ok(data.timeline.findings.includes("El agente no vio el contacto del comprador."));
});

test("una compra anterior a «Ver contacto» avisa que no hay registro de cuándo el agente vio el contacto", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  await prisma.leadPurchase.update({
    where: { id: c.purchase.id },
    data: { purchasedAt: new Date("2026-11-01T12:00:00Z") },
  });
  const refund = await openRefund(c);

  const { timeline } = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });
  assert.ok(timeline.findings.some((f) => f.includes("anterior a «Ver contacto»")));
});

test("calcular la línea de tiempo no marca mensajes como leídos ni escribe nada más que el registro de acceso", async () => {
  const admin = await makeUser("ADMIN");
  const c = await makeCase();
  const msg = await sendTextMessageAsAgent({
    agentUserId: c.agentUser.id,
    agentProfileId: c.agentProfile.id,
    leadPurchaseId: c.purchase.id,
    body: "Hola",
  });
  const refund = await openRefund(c);
  const before = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: msg.id } });

  const { timeline } = await getRefundCaseForAdmin({ adminUserId: admin.id, refundRequestId: refund.id });

  const after = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: msg.id } });
  assert.equal(after.readAt, before.readAt, "el administrador no marca nada como leído");
  assert.equal(after.readAt, null);
  assert.ok(timeline.findings.includes("El comprador no abrió la conversación: ningún mensaje del agente figura como leído."));
});
