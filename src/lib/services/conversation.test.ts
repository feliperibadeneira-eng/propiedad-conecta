// Conversation/ConversationMessage son modelos nuevos sin service layer
// todavía (PR #16) — estos tests ejercitan Prisma directamente (igual que
// el property.test.ts original de PR #10), validando solo el esquema: la
// creación automática dentro de purchaseWithCredits, el constraint único
// de leadPurchaseId, las reglas de borrado (Cascade/SetNull/Restrict) y
// los dos tipos de mensaje.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db";
import { hashPassword } from "../password";
import {
  purchaseWithCredits,
  requestRefund,
  revealBuyerContact,
  approveRefund,
  rejectRefund,
  updateRefundAuditChecklist,
  completeRefundAudit,
} from "./purchase";
import { getPurchasedLeadDetail, getPurchasedLeadsForAgent } from "./leads";
import { createProperty, updateProperty } from "./properties";
import { shareProperty, PropertyShareError } from "./propertyShares";
import { addPropertyImages, retirePropertyImage } from "./propertyImages";
import { parsePropertySnapshot } from "@/lib/propertySnapshot";
import {
  getConversationForAgent,
  getConversationForBuyer,
  listMessagesForAgent,
  listMessagesForBuyer,
  pollMessagesForBuyer,
  pollMessagesForAgent,
  sendTextMessageAsAgent,
  sendTextMessageAsBuyer,
  sendPropertyShareMessage,
  ConversationError,
} from "./conversation";

const RUN_ID = Date.now().toString(36);
const createdUserIds: string[] = [];
const createdRequestIds: string[] = [];

async function makeUser(role: "BUYER" | "AGENT") {
  const user = await prisma.user.create({
    data: {
      email: `test-conversation-${role.toLowerCase()}-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: role === "AGENT" ? "Agente de prueba" : "Comprador de prueba",
      phone: "0990000000",
      role,
    },
  });
  createdUserIds.push(user.id);
  return user;
}

async function makeAgent(credits = 50) {
  const user = await makeUser("AGENT");
  const profile = await prisma.agentProfile.create({
    data: { userId: user.id, creditsBalance: credits },
  });
  return { user, profile };
}

async function makeBuyerWithRequest() {
  const user = await makeUser("BUYER");
  const buyerProfile = await prisma.buyerProfile.create({
    data: { userId: user.id, contactConsent: true },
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
      contactName: user.name,
      contactPhone: user.phone!,
      contactPreference: "WHATSAPP",
      dataSharingConsent: true,
      maxAgents: 3,
      leadPrice: 0,
    },
  });
  createdRequestIds.push(request.id);
  return { user, buyerProfile, request };
}

// Crea un LeadPurchase real (vía purchaseWithCredits, no un insert
// directo) — es lo que debe disparar la creación automática de la
// Conversation (PR #16).
async function makeLeadPurchase() {
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);
  const { user: buyerUser, buyerProfile, request } = await makeBuyerWithRequest();
  const purchase = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: request.id,
  });
  return { agentUser, agentProfile, buyerUser, buyerProfile, request, purchase };
}

async function makeProperty(agentProfileId: string) {
  return createProperty(agentProfileId, {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    title: "Propiedad de prueba (conversación)",
    price: 120000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 90,
  });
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

test("purchaseWithCredits crea automáticamente una Conversation para el LeadPurchase nuevo", async () => {
  const { purchase } = await makeLeadPurchase();
  const conversation = await prisma.conversation.findUnique({
    where: { leadPurchaseId: purchase.id },
  });
  assert.ok(conversation, "debe existir una Conversation para este LeadPurchase");
  assert.equal(conversation!.leadPurchaseId, purchase.id);
});

test("no se puede crear una segunda Conversation para el mismo LeadPurchase (constraint único)", async () => {
  const { purchase } = await makeLeadPurchase();
  await assert.rejects(() =>
    prisma.conversation.create({ data: { leadPurchaseId: purchase.id } }),
  );
});

test("borrar el LeadPurchase borra en cascada su Conversation", async () => {
  // LeadPurchase nunca se borra en el flujo real de la app (confirmado en
  // el informe de PR #15), pero el comportamiento de cascada a nivel de
  // esquema debe seguir siendo correcto.
  const { purchase } = await makeLeadPurchase();
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { leadPurchaseId: purchase.id },
  });
  await prisma.leadPurchase.delete({ where: { id: purchase.id } });
  const found = await prisma.conversation.findUnique({ where: { id: conversation.id } });
  assert.equal(found, null);
});

test("un mensaje TEXT se crea con senderUserId y body; el type por defecto es TEXT", async () => {
  const { agentUser, purchase } = await makeLeadPurchase();
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { leadPurchaseId: purchase.id },
  });
  const message = await prisma.conversationMessage.create({
    data: {
      conversationId: conversation.id,
      senderUserId: agentUser.id,
      body: "Hola, vi tu solicitud y tengo algo que podría interesarte.",
    },
  });
  assert.equal(message.type, "TEXT");
  assert.equal(message.senderUserId, agentUser.id);
  assert.equal(message.propertyShareId, null);
});

test("un mensaje PROPERTY_SHARE referencia un PropertyShare existente sin duplicar sus datos", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  const share = await shareProperty(agentProfile.id, purchase.id, property.id);
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { leadPurchaseId: purchase.id },
  });

  const message = await prisma.conversationMessage.create({
    data: {
      conversationId: conversation.id,
      senderUserId: agentUser.id,
      type: "PROPERTY_SHARE",
      propertyShareId: share.id,
    },
  });

  const withShare = await prisma.conversationMessage.findUniqueOrThrow({
    where: { id: message.id },
    include: { propertyShare: { include: { property: true } } },
  });
  assert.equal(withShare.body, null, "el mensaje no duplica datos de la propiedad");
  assert.equal(withShare.propertyShare?.property?.id, property.id);
  assert.equal(withShare.propertyShare?.property?.title, property.title);
});

test("borrar la Conversation borra en cascada sus mensajes", async () => {
  const { agentUser, purchase } = await makeLeadPurchase();
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { leadPurchaseId: purchase.id },
  });
  const message = await prisma.conversationMessage.create({
    data: { conversationId: conversation.id, senderUserId: agentUser.id, body: "hola" },
  });
  await prisma.conversation.delete({ where: { id: conversation.id } });
  const found = await prisma.conversationMessage.findUnique({ where: { id: message.id } });
  assert.equal(found, null);
});

test("borrar el PropertyShare referenciado deja propertyShareId en null; el mensaje sobrevive (SetNull)", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  const share = await shareProperty(agentProfile.id, purchase.id, property.id);
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { leadPurchaseId: purchase.id },
  });
  const message = await prisma.conversationMessage.create({
    data: {
      conversationId: conversation.id,
      senderUserId: agentUser.id,
      type: "PROPERTY_SHARE",
      propertyShareId: share.id,
    },
  });

  await prisma.propertyShare.delete({ where: { id: share.id } });

  const found = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } });
  assert.equal(found.propertyShareId, null);
});

test("borrar un User que envió mensajes falla (Restrict) — protege el historial de evidencia", async () => {
  const { agentUser, purchase } = await makeLeadPurchase();
  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { leadPurchaseId: purchase.id },
  });
  const message = await prisma.conversationMessage.create({
    data: { conversationId: conversation.id, senderUserId: agentUser.id, body: "hola" },
  });

  await assert.rejects(() => prisma.user.delete({ where: { id: agentUser.id } }));

  // Limpieza manual: el after() global borra usuarios por id al final del
  // archivo, así que hay que quitar el mensaje que bloquea el borrado para
  // no dejar datos huérfanos en la base de desarrollo.
  await prisma.conversationMessage.delete({ where: { id: message.id } });
});

test("la relación Conversation <-> LeadPurchase carga correctamente desde ambos lados", async () => {
  const { purchase } = await makeLeadPurchase();

  const conversation = await prisma.conversation.findUniqueOrThrow({
    where: { leadPurchaseId: purchase.id },
    include: { leadPurchase: true },
  });
  assert.equal(conversation.leadPurchase.id, purchase.id);

  const withConversation = await prisma.leadPurchase.findUniqueOrThrow({
    where: { id: purchase.id },
    include: { conversation: true },
  });
  assert.equal(withConversation.conversation?.id, conversation.id);
});

// ========== Capa de servicio (PR #17): autorización, envío, rate limiting, paginación ==========

test("getConversationForAgent devuelve la conversación cuando el agente es dueño del LeadPurchase", async () => {
  const { agentProfile, purchase } = await makeLeadPurchase();
  const conversation = await getConversationForAgent(agentProfile.id, purchase.id);
  assert.equal(conversation.leadPurchaseId, purchase.id);
});

test("getConversationForAgent lanza error si el agente no es dueño del LeadPurchase (ajeno)", async () => {
  const { purchase } = await makeLeadPurchase();
  const { profile: otherAgent } = await makeAgent(0);
  await assert.rejects(
    () => getConversationForAgent(otherAgent.id, purchase.id),
    ConversationError,
  );
});

test("getConversationForBuyer devuelve la conversación cuando el comprador es dueño del LeadPurchase", async () => {
  const { buyerProfile, purchase } = await makeLeadPurchase();
  const conversation = await getConversationForBuyer(buyerProfile.id, purchase.id);
  assert.equal(conversation.leadPurchaseId, purchase.id);
});

test("getConversationForBuyer lanza error si el comprador no es dueño del LeadPurchase (ajeno)", async () => {
  const { purchase } = await makeLeadPurchase();
  const { buyerProfile: otherBuyer } = await makeBuyerWithRequest();
  await assert.rejects(
    () => getConversationForBuyer(otherBuyer.id, purchase.id),
    ConversationError,
  );
});

test("sendTextMessageAsAgent crea un mensaje TEXT con el senderUserId del agente", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const message = await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    body: "Hola, vi tu solicitud.",
  });
  assert.equal(message.type, "TEXT");
  assert.equal(message.senderUserId, agentUser.id);
  assert.equal(message.body, "Hola, vi tu solicitud.");
});

test("sendTextMessageAsBuyer crea un mensaje TEXT con el senderUserId del comprador", async () => {
  const { buyerUser, buyerProfile, purchase } = await makeLeadPurchase();
  const message = await sendTextMessageAsBuyer({
    buyerUserId: buyerUser.id,
    buyerProfileId: buyerProfile.id,
    leadPurchaseId: purchase.id,
    body: "Hola, gracias por contactarme.",
  });
  assert.equal(message.type, "TEXT");
  assert.equal(message.senderUserId, buyerUser.id);
});

test("sendTextMessageAsAgent rechaza un body vacío o compuesto únicamente por espacios", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  await assert.rejects(
    () => sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: "   ",
    }),
    ConversationError,
  );
  const count = await prisma.conversationMessage.count({ where: { senderUserId: agentUser.id } });
  assert.equal(count, 0, "no debe crearse ningún mensaje");
});

test("sendTextMessageAsAgent rechaza un body de más de 2000 caracteres", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  await assert.rejects(
    () => sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: "a".repeat(2001),
    }),
    ConversationError,
  );
});

test("sendTextMessageAsAgent/Buyer bloquean un email, un link o un teléfono, y dejan pasar un presupuesto", async () => {
  const { agentUser, agentProfile, buyerUser, buyerProfile, purchase } = await makeLeadPurchase();
  const asAgent = (body: string) =>
    sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body,
    });
  const asBuyer = (body: string) =>
    sendTextMessageAsBuyer({
      buyerUserId: buyerUser.id,
      buyerProfileId: buyerProfile.id,
      leadPurchaseId: purchase.id,
      body,
    });

  await assert.rejects(() => asAgent("Escríbeme a juan.perez@gmail.com"), ConversationError);
  await assert.rejects(() => asBuyer("Mejor hablemos por wa.me/593987654321"), ConversationError);
  // Teléfonos: del agente y del comprador, con el mensaje en español neutro.
  await assert.rejects(
    () => asAgent("Te contacto al 0998887766 si prefieres"),
    (e: unknown) =>
      e instanceof ConversationError &&
      /^No puedes compartir un teléfono por el chat/.test(e.message) &&
      !/podés/.test(e.message),
  );
  await assert.rejects(() => asBuyer("Mi número es 099 123 4567"), ConversationError);
  await assert.rejects(() => asBuyer("Llámame al +593 99 123 4567"), ConversationError);

  const blockedCount = await prisma.conversationMessage.count({
    where: { senderUserId: { in: [agentUser.id, buyerUser.id] } },
  });
  assert.equal(blockedCount, 0, "ningún mensaje bloqueado debe haberse creado");

  // Los números normales del negocio siguen pasando.
  for (const body of [
    "Mi presupuesto máximo es 1850000",
    "Busco hasta $150.000, de 120 m2 y 3 habitaciones",
    "Podemos visitarla el 15-12-2026 a las 10:30",
  ]) {
    const message = await asBuyer(body);
    assert.equal(message.body, body);
  }
});

test("sendTextMessageAsAgent lanza error si el agente no es dueño del LeadPurchase (ajeno) y no crea ningún mensaje", async () => {
  const { purchase } = await makeLeadPurchase();
  const { user: otherAgentUser, profile: otherAgent } = await makeAgent(0);
  await assert.rejects(
    () => sendTextMessageAsAgent({
      agentUserId: otherAgentUser.id,
      agentProfileId: otherAgent.id,
      leadPurchaseId: purchase.id,
      body: "Intento no autorizado",
    }),
    ConversationError,
  );
  const count = await prisma.conversationMessage.count({ where: { senderUserId: otherAgentUser.id } });
  assert.equal(count, 0, "no debe crearse ningún mensaje");
});

test("sendTextMessageAsBuyer lanza error si el comprador no es dueño del LeadPurchase (ajeno) y no crea ningún mensaje", async () => {
  const { purchase } = await makeLeadPurchase();
  const { user: otherBuyerUser, buyerProfile: otherBuyer } = await makeBuyerWithRequest();
  await assert.rejects(
    () => sendTextMessageAsBuyer({
      buyerUserId: otherBuyerUser.id,
      buyerProfileId: otherBuyer.id,
      leadPurchaseId: purchase.id,
      body: "Intento no autorizado",
    }),
    ConversationError,
  );
  const count = await prisma.conversationMessage.count({ where: { senderUserId: otherBuyerUser.id } });
  assert.equal(count, 0, "no debe crearse ningún mensaje");
});

test("sendPropertyShareMessage crea el mensaje PROPERTY_SHARE referenciando el PropertyShare, con body opcional", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);

  const message = await sendPropertyShareMessage({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    propertyId: property.id,
    body: "Mira esta, creo que te puede interesar",
  });

  assert.equal(message.type, "PROPERTY_SHARE");
  assert.equal(message.body, "Mira esta, creo que te puede interesar");
  assert.ok(message.propertyShareId);

  const share = await prisma.propertyShare.findUniqueOrThrow({ where: { id: message.propertyShareId! } });
  assert.equal(share.leadPurchaseId, purchase.id);
  assert.equal(share.propertyId, property.id);
});

test("sendPropertyShareMessage sin body guarda body null", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);

  const message = await sendPropertyShareMessage({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    propertyId: property.id,
  });

  assert.equal(message.body, null);
});

test("sendPropertyShareMessage bloquea un comentario con contacto bloqueado, sin compartir la propiedad", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);

  await assert.rejects(
    () => sendPropertyShareMessage({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      propertyId: property.id,
      body: "Escribime directo a juan.perez@gmail.com",
    }),
    ConversationError,
  );
  const shareCount = await prisma.propertyShare.count({
    where: { leadPurchaseId: purchase.id, propertyId: property.id },
  });
  assert.equal(shareCount, 0, "no debe crearse el PropertyShare si el comentario queda bloqueado");
});

test("sendPropertyShareMessage también bloquea un teléfono en el comentario", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  await assert.rejects(
    () => sendPropertyShareMessage({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      propertyId: property.id,
      body: "Mira esta y llámame al 0998887766",
    }),
    ConversationError,
  );
  assert.equal(
    await prisma.propertyShare.count({ where: { leadPurchaseId: purchase.id, propertyId: property.id } }),
    0,
  );
});

test("sendPropertyShareMessage no duplica: reenviar la misma propiedad devuelve el mensaje que ya existe", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  const params = {
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    propertyId: property.id,
  };

  const first = await sendPropertyShareMessage(params);
  const second = await sendPropertyShareMessage(params);

  assert.equal(second.id, first.id, "el segundo envío devuelve el mismo mensaje");
  assert.equal(second.propertyShareId, first.propertyShareId);
  const shareCount = await prisma.propertyShare.count({
    where: { leadPurchaseId: purchase.id, propertyId: property.id },
  });
  assert.equal(shareCount, 1, "no debe duplicarse el PropertyShare");
  const messageCount = await prisma.conversationMessage.count({
    where: { type: "PROPERTY_SHARE", propertyShareId: first.propertyShareId },
  });
  assert.equal(messageCount, 1, "no debe duplicarse el mensaje (doble clic, reintento)");
});

test("sendPropertyShareMessage deja el registro de compartida, el mensaje y la copia en una sola operación", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);

  const message = await sendPropertyShareMessage({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    propertyId: property.id,
  });

  assert.equal(await prisma.propertyShare.count({ where: { leadPurchaseId: purchase.id } }), 1);
  const stored = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } });
  assert.ok(stored.propertySnapshot, "el mensaje guarda la copia de lo compartido");
  assert.equal((stored.propertySnapshot as { title?: string }).title, "Propiedad de prueba (conversación)");
});

test("la copia guarda la lista ordenada de fotos vigentes: sin las retiradas", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  const [a, b, c] = await addPropertyImages(agentProfile.id, property.id, [
    { data: new Uint8Array([1]), mimeType: "image/png" },
    { data: new Uint8Array([2]), mimeType: "image/png" },
    { data: new Uint8Array([3]), mimeType: "image/png" },
  ]);
  await retirePropertyImage(agentProfile.id, property.id, b.id); // ya no es de la propiedad

  const message = await sendPropertyShareMessage({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    propertyId: property.id,
  });

  const stored = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } });
  const snap = parsePropertySnapshot(stored.propertySnapshot);
  assert.equal(snap?.version, 2);
  assert.deepEqual(snap?.photoIds, [a.id, c.id]);
  assert.equal(snap?.photoCount, 2);
  assert.equal(snap?.primaryPhotoId, a.id);
  // Los bytes no se copian al mensaje: solo identificadores.
  assert.ok(!JSON.stringify(stored.propertySnapshot).includes("data"));
});

test("el comprador lee en el chat el título actual, y con una devolución solicitada el de lo que se compartió", async () => {
  const { agentUser, agentProfile, buyerProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  const ORIGINAL = "Propiedad de prueba (conversación)";
  const BASE = {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    price: 120000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 90,
  } as const;
  const titleOf = (page: { messages: { type: string; propertyShare: { property: { title: string } | null } | null }[] }) =>
    page.messages.find((m) => m.type === "PROPERTY_SHARE")?.propertyShare?.property?.title;

  const shared = await sendPropertyShareMessage({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    propertyId: property.id,
  });

  // Sin devolución: vale el título de hoy, para las dos partes.
  await updateProperty(agentProfile.id, property.id, { ...BASE, title: "Título corregido por el agente" });
  assert.equal(titleOf(await listMessagesForBuyer(buyerProfile.id, purchase.id)), "Título corregido por el agente");

  // Se pide la devolución y después el agente cambia el título.
  await requestRefund({
    agentProfileId: agentProfile.id,
    agentUserId: agentUser.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Número incorrecto",
  });
  await updateProperty(agentProfile.id, property.id, { ...BASE, title: "Casa — llámame al 099 123 4567" });

  assert.equal(
    titleOf(await listMessagesForBuyer(buyerProfile.id, purchase.id)),
    ORIGINAL,
    "el comprador lee el título de lo que se compartió, no el cambiado después",
  );
  const polled = await pollMessagesForBuyer(buyerProfile.id, (await prisma.buyerProfile.findUniqueOrThrow({ where: { id: buyerProfile.id } })).userId, purchase.id, {
    createdAt: new Date(shared.createdAt.getTime() - 1000),
    id: "00000000-0000-0000-0000-000000000000",
  });
  assert.equal(titleOf(polled), ORIGINAL, "también al sondear mensajes nuevos");
  // El agente sigue viendo su propiedad como está hoy.
  assert.equal(titleOf(await listMessagesForAgent(agentProfile.id, purchase.id)), "Casa — llámame al 099 123 4567");
});

test("si el mensaje no se puede guardar, la propiedad tampoco queda como compartida", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);

  // Fallo simulado en la base: rechaza solo los mensajes de propiedad compartida.
  // Se limpia al empezar y al terminar, para no dejar nada si una ejecución se corta.
  const dropFailure = async () => {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_falla_mensaje_compartir ON "ConversationMessage"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_falla_mensaje_compartir()`);
  };
  await dropFailure();
  await prisma.$executeRawUnsafe(
    `CREATE FUNCTION test_falla_mensaje_compartir() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fallo simulado'; END $$`,
  );
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER test_falla_mensaje_compartir BEFORE INSERT ON "ConversationMessage" FOR EACH ROW WHEN (NEW.type = 'PROPERTY_SHARE') EXECUTE FUNCTION test_falla_mensaje_compartir()`,
  );
  try {
    await assert.rejects(() =>
      sendPropertyShareMessage({
        agentUserId: agentUser.id,
        agentProfileId: agentProfile.id,
        leadPurchaseId: purchase.id,
        propertyId: property.id,
      }),
    );
  } finally {
    await dropFailure();
  }

  assert.equal(
    await prisma.propertyShare.count({ where: { leadPurchaseId: purchase.id } }),
    0,
    "sin mensaje no debe quedar la propiedad como «Compartida»",
  );
  assert.equal(
    await prisma.conversationMessage.count({ where: { type: "PROPERTY_SHARE", conversation: { leadPurchaseId: purchase.id } } }),
    0,
  );
});

test("sendPropertyShareMessage crea el mensaje que le falta a una propiedad que ya figuraba como compartida", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  // Compartida por el camino antiguo: registro sin mensaje.
  await shareProperty(agentProfile.id, purchase.id, property.id);

  const message = await sendPropertyShareMessage({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    propertyId: property.id,
  });

  assert.equal(await prisma.propertyShare.count({ where: { leadPurchaseId: purchase.id } }), 1);
  const stored = await prisma.conversationMessage.findUniqueOrThrow({ where: { id: message.id } });
  assert.ok(stored.propertySnapshot);
});

test("sin conversación no se comparte nada y el agente recibe un error claro", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  await prisma.conversation.delete({ where: { leadPurchaseId: purchase.id } });

  await assert.rejects(
    () =>
      sendPropertyShareMessage({
        agentUserId: agentUser.id,
        agentProfileId: agentProfile.id,
        leadPurchaseId: purchase.id,
        propertyId: property.id,
      }),
    ConversationError,
  );
  assert.equal(await prisma.propertyShare.count({ where: { leadPurchaseId: purchase.id } }), 0);
});

test("la propiedad compartida llega a las partes solo con id y título (nada que no se pueda enviar al navegador)", async () => {
  const { agentUser, agentProfile, buyerProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);

  const sent = await sendPropertyShareMessage({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    propertyId: property.id,
  });
  const agentView = (await listMessagesForAgent(agentProfile.id, purchase.id)).messages[0];
  const buyerView = (await listMessagesForBuyer(buyerProfile.id, purchase.id)).messages[0];

  for (const m of [sent, agentView, buyerView]) {
    assert.deepEqual(Object.keys(m.propertyShare!.property!).sort(), ["id", "title"]);
    assert.equal(m.propertyShare!.property!.title, "Propiedad de prueba (conversación)");
    assert.equal("propertySnapshot" in m, false, "la copia es solo para el administrador");
  }
});

test("sendPropertyShareMessage rechaza una propiedad ajena (propaga PropertyShareError) sin crear ningún mensaje", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const { profile: otherAgent } = await makeAgent(0);
  const foreignProperty = await makeProperty(otherAgent.id);

  await assert.rejects(
    () => sendPropertyShareMessage({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      propertyId: foreignProperty.id,
    }),
    PropertyShareError,
  );
  const count = await prisma.conversationMessage.count({ where: { senderUserId: agentUser.id } });
  assert.equal(count, 0, "no debe crearse ningún mensaje");
});

test("sendPropertyShareMessage rechaza una propiedad propia que no está DISPONIBLE", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  await prisma.property.update({ where: { id: property.id }, data: { status: "PAUSADA" } });

  await assert.rejects(
    () => sendPropertyShareMessage({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      propertyId: property.id,
    }),
    PropertyShareError,
  );
});

test("sendPropertyShareMessage rechaza un comentario de más de 2000 caracteres", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);

  await assert.rejects(
    () => sendPropertyShareMessage({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      propertyId: property.id,
      body: "a".repeat(2001),
    }),
    ConversationError,
  );
  const shareCount = await prisma.propertyShare.count({ where: { leadPurchaseId: purchase.id } });
  assert.equal(shareCount, 0, "al validarse ANTES de llamar a shareProperty, tampoco debe crearse el PropertyShare");
});

test("rate limiting: el mensaje número 11 en la misma conversación y remitente dentro de 60s es rechazado", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();

  for (let i = 0; i < 10; i++) {
    await sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: `Mensaje ${i}`,
    });
  }

  await assert.rejects(
    () => sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: "Mensaje número 11",
    }),
    ConversationError,
  );

  const count = await prisma.conversationMessage.count({ where: { conversationId: (await prisma.conversation.findUniqueOrThrow({ where: { leadPurchaseId: purchase.id } })).id } });
  assert.equal(count, 10, "el mensaje número 11 no debe haberse creado");
});

test("rate limiting: el límite es por conversación y remitente, no global — otra conversación del mismo agente no se ve afectada", async () => {
  const { agentUser, agentProfile, purchase: purchaseA } = await makeLeadPurchase();
  const { request: requestB } = await makeBuyerWithRequest();
  const purchaseB = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: requestB.id,
  });

  for (let i = 0; i < 10; i++) {
    await sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchaseA.id,
      body: `Mensaje ${i}`,
    });
  }
  await assert.rejects(() =>
    sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchaseA.id,
      body: "Bloqueado en A",
    }),
  );

  // La misma pareja agente+comprador, pero en el hilo de otra solicitud
  // (otra Conversation): no debe estar afectada por el límite de A.
  const messageInB = await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchaseB.id,
    body: "No debería estar bloqueado en B",
  });
  assert.ok(messageInB.id);
});

test("rate limiting: el límite es por remitente — el otro participante de la misma conversación no se ve afectado", async () => {
  const { agentUser, agentProfile, buyerUser, buyerProfile, purchase } = await makeLeadPurchase();

  for (let i = 0; i < 10; i++) {
    await sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: `Mensaje ${i}`,
    });
  }

  const buyerMessage = await sendTextMessageAsBuyer({
    buyerUserId: buyerUser.id,
    buyerProfileId: buyerProfile.id,
    leadPurchaseId: purchase.id,
    body: "El comprador no está bloqueado por los mensajes del agente",
  });
  assert.ok(buyerMessage.id);
});

test("listMessagesForAgent devuelve los mensajes más recientes primero", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const conversation = await prisma.conversation.findUniqueOrThrow({ where: { leadPurchaseId: purchase.id } });

  const base = Date.now();
  const bodies = ["primero", "segundo", "tercero"];
  for (let i = 0; i < bodies.length; i++) {
    await prisma.conversationMessage.create({
      data: {
        conversationId: conversation.id,
        senderUserId: agentUser.id,
        body: bodies[i],
        createdAt: new Date(base + i * 1000),
      },
    });
  }

  const { messages, nextCursor } = await listMessagesForAgent(agentProfile.id, purchase.id);
  assert.deepEqual(messages.map((m) => m.body), ["tercero", "segundo", "primero"]);
  assert.equal(nextCursor, null);
});

test("listMessagesForAgent pagina con cursor estable, sin duplicar ni saltar filas", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const conversation = await prisma.conversation.findUniqueOrThrow({ where: { leadPurchaseId: purchase.id } });

  const base = Date.now();
  const total = 5;
  for (let i = 0; i < total; i++) {
    await prisma.conversationMessage.create({
      data: {
        conversationId: conversation.id,
        senderUserId: agentUser.id,
        body: `mensaje-${i}`,
        createdAt: new Date(base + i * 1000),
      },
    });
  }

  const collected: string[] = [];
  let cursor: { createdAt: Date; id: string } | undefined;
  for (let page = 0; page < total; page++) {
    const result = await listMessagesForAgent(agentProfile.id, purchase.id, { cursor, limit: 2 });
    collected.push(...result.messages.map((m) => m.body!));
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }

  assert.deepEqual(collected, ["mensaje-4", "mensaje-3", "mensaje-2", "mensaje-1", "mensaje-0"]);
  assert.equal(new Set(collected).size, total, "no debe haber filas duplicadas entre páginas");
});

test("listMessagesForBuyer lanza error si el comprador no es dueño del LeadPurchase (ajeno)", async () => {
  const { purchase } = await makeLeadPurchase();
  const { buyerProfile: otherBuyer } = await makeBuyerWithRequest();
  await assert.rejects(
    () => listMessagesForBuyer(otherBuyer.id, purchase.id),
    ConversationError,
  );
});


// ---------- «Contactada» automática con el primer mensaje del agente ----------

test("el primer mensaje del agente pasa el lead a «Contactada», con la fecha de ese mensaje", async () => {
  const { agentUser, agentProfile, purchase, request } = await makeLeadPurchase();
  assert.equal(purchase.status, "PURCHASED");

  const message = await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    body: "Hola, vi tu solicitud",
  });

  const after = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(after.status, "CONTACTED");
  assert.equal(after.contactedAt?.getTime(), message.createdAt.getTime());

  const history = await prisma.leadStatusHistory.findMany({ where: { leadPurchaseId: purchase.id, toStatus: "CONTACTED" } });
  assert.equal(history.length, 1);
  assert.equal(history[0].fromStatus, "PURCHASED");
  assert.equal(history[0].changedByUserId, agentUser.id);
  assert.equal(history[0].reason, "Primer mensaje del agente");
  const events = await prisma.analyticsEvent.findMany({ where: { requestId: request.id, type: "lead_contacted" } });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].metadata, { via: "first_message" });
});

test("un segundo mensaje no mueve la fecha: el plazo de la devolución no se reinicia escribiendo otra vez", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    body: "Primer mensaje",
  });
  const first = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });

  await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    body: "Segundo mensaje",
  });
  const second = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(second.contactedAt?.getTime(), first.contactedAt?.getTime());
  assert.equal(await prisma.leadStatusHistory.count({ where: { leadPurchaseId: purchase.id, toStatus: "CONTACTED" } }), 1);
});

test("un mensaje del comprador no pasa el lead a «Contactada»", async () => {
  const { buyerUser, buyerProfile, purchase } = await makeLeadPurchase();
  await sendTextMessageAsBuyer({
    buyerUserId: buyerUser.id,
    buyerProfileId: buyerProfile.id,
    leadPurchaseId: purchase.id,
    body: "Hola, ¿quién eres?",
  });
  const after = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(after.status, "PURCHASED");
  assert.equal(after.contactedAt, null);
});

test("compartir una propiedad con «Enviar» también pasa el lead a «Contactada»", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const property = await makeProperty(agentProfile.id);
  const message = await sendPropertyShareMessage({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    propertyId: property.id,
  });
  const after = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(after.status, "CONTACTED");
  assert.equal(after.contactedAt?.getTime(), message.createdAt.getTime());
});

test("un lead que ya avanzó no retrocede a «Contactada» porque el agente escriba", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  await prisma.leadPurchase.update({ where: { id: purchase.id }, data: { status: "RESPONDED" } });
  await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    body: "Gracias por responder",
  });
  const after = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(after.status, "RESPONDED");
  assert.equal(after.contactedAt, null);
});

test("si el mensaje no se puede guardar, el lead no pasa a «Contactada»", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  await assert.rejects(
    sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: "   ",
    }),
  );
  const after = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(after.status, "PURCHASED");
});

test("devolución «no respondió»: el plazo cuenta desde el primer mensaje del agente", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const refundParams = {
    agentProfileId: agentProfile.id,
    agentUserId: agentUser.id,
    leadPurchaseId: purchase.id,
    category: "NO_RESPONSE" as const,
    reason: "El comprador no respondió",
  };

  // Sin escribirle al comprador todavía: no se puede.
  await assert.rejects(requestRefund(refundParams), /Primero escríbele al comprador por el chat/);

  const message = await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    body: "Hola, ¿sigues interesado?",
  });
  // Recién escribió: falta tiempo.
  await assert.rejects(requestRefund(refundParams), /Todavía no pasaron las \d+ horas desde tu primer mensaje/);

  // Pasado el plazo desde ese mensaje, ya se puede.
  await prisma.leadPurchase.update({
    where: { id: purchase.id },
    data: { contactedAt: new Date(message.createdAt.getTime() - 49 * 60 * 60 * 1000) },
  });
  const refund = await requestRefund(refundParams);
  assert.equal(refund.category, "NO_RESPONSE");
});

// ---------- Chat cerrado mientras hay una devolución (y cuando el lead termina) ----------

const CHAT_CERRADO = /El chat está cerrado mientras se revisa una solicitud de devolución/;
const CHAT_TERMINADO = /Este chat está cerrado porque el lead ya no está activo/;

async function makeAdmin() {
  const user = await prisma.user.create({
    data: {
      email: `test-conversation-admin-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      phone: "0990000001",
      role: "ADMIN",
    },
  });
  createdUserIds.push(user.id);
  return user;
}

// El administrador solo puede decidir una devolución cuando completó su auditoría.
async function completeAuditFor(refundRequestId: string, adminUserId: string) {
  await updateRefundAuditChecklist({
    refundRequestId,
    patch: {
      reviewedClaimInfo: true,
      reviewedOriginalRequest: true,
      reviewedConversation: true,
      reviewedOperationHistory: true,
      reviewedContactReveal: true,
      reviewedPaymentAndCredits: true,
    },
  });
  await completeRefundAudit({ refundRequestId, adminUserId });
}

// Un lead con una conversación en marcha (el agente ya escribió), listo para pedir
// una devolución de la categoría que se quiera.
async function makeLeadWithRefund(category: "NO_RESPONSE" | "LEAD_QUALITY" | "PLATFORM_ERROR") {
  const lead = await makeLeadPurchase();
  const message = await sendTextMessageAsAgent({
    agentUserId: lead.agentUser.id,
    agentProfileId: lead.agentProfile.id,
    leadPurchaseId: lead.purchase.id,
    body: "Hola, ¿sigues interesado?",
  });
  if (category === "NO_RESPONSE") {
    await prisma.leadPurchase.update({
      where: { id: lead.purchase.id },
      data: { contactedAt: new Date(message.createdAt.getTime() - 49 * 60 * 60 * 1000) },
    });
  }
  const refund = await requestRefund({
    agentProfileId: lead.agentProfile.id,
    agentUserId: lead.agentUser.id,
    leadPurchaseId: lead.purchase.id,
    category,
    reason: "Motivo de prueba",
  });
  return { ...lead, refund };
}

async function messageCount(conversationLeadPurchaseId: string) {
  return prisma.conversationMessage.count({
    where: { conversation: { leadPurchaseId: conversationLeadPurchaseId } },
  });
}

for (const category of ["NO_RESPONSE", "LEAD_QUALITY", "PLATFORM_ERROR"] as const) {
  test(`devolución «${category}» solicitada: el agente ya no puede escribir ni enviar propiedades, y el comprador tampoco`, async () => {
    const { agentUser, agentProfile, buyerUser, buyerProfile, purchase } = await makeLeadWithRefund(category);
    const property = await makeProperty(agentProfile.id);
    const before = await messageCount(purchase.id);

    await assert.rejects(
      sendTextMessageAsAgent({
        agentUserId: agentUser.id,
        agentProfileId: agentProfile.id,
        leadPurchaseId: purchase.id,
        body: "¿Me respondes por favor?",
      }),
      (e) => e instanceof ConversationError && CHAT_CERRADO.test(e.message),
    );
    await assert.rejects(
      sendTextMessageAsBuyer({
        buyerUserId: buyerUser.id,
        buyerProfileId: buyerProfile.id,
        leadPurchaseId: purchase.id,
        body: "Sí, aquí estoy",
      }),
      (e) => e instanceof ConversationError && CHAT_CERRADO.test(e.message),
    );
    await assert.rejects(
      sendPropertyShareMessage({
        agentUserId: agentUser.id,
        agentProfileId: agentProfile.id,
        leadPurchaseId: purchase.id,
        propertyId: property.id,
      }),
      (e) => e instanceof ConversationError && CHAT_CERRADO.test(e.message),
    );

    assert.equal(await messageCount(purchase.id), before, "no se creó ningún mensaje");
    assert.equal(
      await prisma.propertyShare.count({ where: { leadPurchaseId: purchase.id } }),
      0,
      "rechazar el envío tampoco deja la propiedad como compartida",
    );
  });
}

test("con el chat cerrado las dos partes siguen pudiendo leer la conversación", async () => {
  const { agentProfile, buyerProfile, purchase } = await makeLeadWithRefund("LEAD_QUALITY");
  const agentPage = await listMessagesForAgent(agentProfile.id, purchase.id);
  const buyerPage = await listMessagesForBuyer(buyerProfile.id, purchase.id);
  assert.equal(agentPage.messages.length, 1);
  assert.equal(buyerPage.messages.length, 1);
});

test("el sondeo avisa si el chat está cerrado, para que el panel abierto se actualice solo", async () => {
  const lead = await makeLeadPurchase();
  const cursor = { createdAt: new Date(0), id: "00000000-0000-0000-0000-000000000000" };
  const agentOpen = await pollMessagesForAgent(lead.agentProfile.id, lead.agentUser.id, lead.purchase.id, cursor);
  const buyerOpen = await pollMessagesForBuyer(lead.buyerProfile.id, lead.buyerUser.id, lead.purchase.id, cursor);
  assert.equal(agentOpen.chatClosed, null, "abierto mientras no hay devolución");
  assert.equal(buyerOpen.chatClosed, null);

  await prisma.leadPurchase.update({ where: { id: lead.purchase.id }, data: { status: "REFUND_REQUESTED" } });
  const agentClosed = await pollMessagesForAgent(lead.agentProfile.id, lead.agentUser.id, lead.purchase.id, cursor);
  const buyerClosed = await pollMessagesForBuyer(lead.buyerProfile.id, lead.buyerUser.id, lead.purchase.id, cursor);
  assert.equal(agentClosed.chatClosed, "REFUND_PENDING");
  assert.equal(buyerClosed.chatClosed, "REFUND_PENDING");
});

test("si el administrador rechaza la devolución, el chat se vuelve a abrir solo", async () => {
  const { agentUser, agentProfile, buyerUser, buyerProfile, purchase, refund } = await makeLeadWithRefund("LEAD_QUALITY");
  const admin = await makeAdmin();
  await assert.rejects(
    sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: "Mientras tanto",
    }),
    CHAT_CERRADO,
  );

  await completeAuditFor(refund.id, admin.id);
  await rejectRefund({ adminUserId: admin.id, refundRequestId: refund.id, decisionReason: "Insuficiente" });

  const fromAgent = await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    body: "Ya puedo escribir otra vez",
  });
  const fromBuyer = await sendTextMessageAsBuyer({
    buyerUserId: buyerUser.id,
    buyerProfileId: buyerProfile.id,
    leadPurchaseId: purchase.id,
    body: "Yo también",
  });
  assert.equal(fromAgent.type, "TEXT");
  assert.equal(fromBuyer.type, "TEXT");
});

test("si el administrador aprueba la devolución, el chat sigue cerrado (el lead ya no está activo)", async () => {
  const { agentUser, agentProfile, buyerUser, buyerProfile, purchase, refund } = await makeLeadWithRefund("LEAD_QUALITY");
  const admin = await makeAdmin();
  await completeAuditFor(refund.id, admin.id);
  await approveRefund({ adminUserId: admin.id, refundRequestId: refund.id, decisionReason: "Correcto" });

  await assert.rejects(
    sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: "¿Hola?",
    }),
    (e) => e instanceof ConversationError && CHAT_TERMINADO.test(e.message),
  );
  await assert.rejects(
    sendTextMessageAsBuyer({
      buyerUserId: buyerUser.id,
      buyerProfileId: buyerProfile.id,
      leadPurchaseId: purchase.id,
      body: "¿Hola?",
    }),
    (e) => e instanceof ConversationError && CHAT_TERMINADO.test(e.message),
  );
});

test("un lead liberado por el agente también cierra el chat", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  await prisma.leadPurchase.update({ where: { id: purchase.id }, data: { status: "RELEASED" } });
  await assert.rejects(
    sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: "¿Hola?",
    }),
    (e) => e instanceof ConversationError && CHAT_TERMINADO.test(e.message),
  );
});

test("un mensaje rechazado por chat cerrado no deja rastro: ni mensaje ni cambio de estado del lead", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  await prisma.leadPurchase.update({ where: { id: purchase.id }, data: { status: "REFUND_REQUESTED" } });
  await assert.rejects(
    sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: "Hola",
    }),
    CHAT_CERRADO,
  );
  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.status, "REFUND_REQUESTED");
  assert.equal(lp.contactedAt, null);
});

test("un mensaje y una solicitud de devolución simultáneos se ordenan: ningún mensaje queda escrito después de pedirla", async () => {
  const { agentUser, agentProfile, purchase } = await makeLeadPurchase();
  const message = await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    body: "Primer mensaje",
  });
  await prisma.leadPurchase.update({
    where: { id: purchase.id },
    data: { contactedAt: new Date(message.createdAt.getTime() - 49 * 60 * 60 * 1000) },
  });

  const [sent, refunded] = await Promise.allSettled([
    sendTextMessageAsAgent({
      agentUserId: agentUser.id,
      agentProfileId: agentProfile.id,
      leadPurchaseId: purchase.id,
      body: "Mensaje al mismo tiempo",
    }),
    requestRefund({
      agentProfileId: agentProfile.id,
      agentUserId: agentUser.id,
      leadPurchaseId: purchase.id,
      category: "NO_RESPONSE",
      reason: "No responde",
    }),
  ]);
  assert.equal(refunded.status, "fulfilled", "la devolución se registra");

  const lp = await prisma.leadPurchase.findUniqueOrThrow({ where: { id: purchase.id } });
  assert.equal(lp.status, "REFUND_REQUESTED");
  const late = await prisma.conversationMessage.count({
    where: { conversation: { leadPurchaseId: purchase.id }, createdAt: { gt: lp.refundRequestedAt! } },
  });
  assert.equal(late, 0, "ningún mensaje posterior al momento de la solicitud");
  if (sent.status === "rejected") assert.match(String(sent.reason), CHAT_CERRADO);
});

// ---------- Nombre del comprador mientras el agente no tiene su contacto ----------

// Un lead cuyo comprador se llama «Luis Morales», con la cuenta separada en
// nombres y apellidos. Los nombres se fijan ANTES de comprar, como en la vida real.
async function makeNamedLead(buyerNames: { firstNames: string | null; lastNames: string | null; name: string }) {
  const { user: agentUser, profile: agentProfile } = await makeAgent(50);
  const { user: buyerUser, buyerProfile, request } = await makeBuyerWithRequest();
  await prisma.user.update({ where: { id: buyerUser.id }, data: buyerNames });
  await prisma.propertyRequest.update({ where: { id: request.id }, data: { contactName: buyerNames.name } });
  const purchase = await purchaseWithCredits({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    requestId: request.id,
  });
  return { agentUser, agentProfile, buyerUser, buyerProfile, request, purchase };
}

const LUIS = { name: "Luis Morales", firstNames: "Luis", lastNames: "Morales" };

test("«Mis leads»: el agente ve «Luis M...» hasta que tiene el contacto, y después el nombre completo", async () => {
  const { agentUser, agentProfile, request } = await makeNamedLead(LUIS);

  const hiddenDetail = await getPurchasedLeadDetail(agentProfile.id, request.id);
  assert.equal(hiddenDetail!.request.contactName, "Luis M...");
  assert.ok(!JSON.stringify(hiddenDetail).includes("Morales"), "el apellido no sale en el detalle");
  const hiddenList = await getPurchasedLeadsForAgent(agentProfile.id);
  const mine = hiddenList.find((p) => p.requestId === request.id)!;
  assert.equal(mine.request.contactName, "Luis M...");
  assert.ok(!JSON.stringify(mine).includes("Morales"), "ni en la lista");
  assert.ok(!("buyer" in mine.request), "la cuenta del comprador no viaja");

  await revealBuyerContact({ agentProfileId: agentProfile.id, agentUserId: agentUser.id, leadPurchaseId: mine.id });
  const shown = await getPurchasedLeadDetail(agentProfile.id, request.id);
  assert.equal(shown!.request.contactName, "Luis Morales");
});

test("una cuenta anterior (sin nombres separados) también se protege", async () => {
  const { agentProfile, request } = await makeNamedLead({ name: "María Fernanda Ortiz Vega", firstNames: null, lastNames: null });
  const detail = await getPurchasedLeadDetail(agentProfile.id, request.id);
  assert.equal(detail!.request.contactName, "María V...");
  assert.ok(!JSON.stringify(detail).includes("Ortiz"));
});

test("chat: el agente ve «Luis M...» sobre los mensajes del comprador; el comprador y el propio agente, su nombre completo", async () => {
  const { agentUser, agentProfile, buyerUser, buyerProfile, purchase } = await makeNamedLead(LUIS);
  await sendTextMessageAsBuyer({
    buyerUserId: buyerUser.id,
    buyerProfileId: buyerProfile.id,
    leadPurchaseId: purchase.id,
    body: "Hola, me interesa",
  });
  await sendTextMessageAsAgent({
    agentUserId: agentUser.id,
    agentProfileId: agentProfile.id,
    leadPurchaseId: purchase.id,
    body: "Con gusto",
  });

  const agentPage = await listMessagesForAgent(agentProfile.id, purchase.id);
  const fromBuyer = agentPage.messages.find((m) => m.sender.role === "BUYER")!;
  const fromAgent = agentPage.messages.find((m) => m.sender.role === "AGENT")!;
  assert.equal(fromBuyer.sender.name, "Luis M...");
  assert.equal(fromAgent.sender.name, "Agente de prueba", "el nombre del propio agente no se toca");
  assert.ok(!JSON.stringify(agentPage).includes("Morales"), "el apellido no llega al navegador del agente");

  // El sondeo (cada pocos segundos) aplica la misma regla.
  const polled = await pollMessagesForAgent(agentProfile.id, agentUser.id, purchase.id, {
    createdAt: new Date(0),
    id: "00000000-0000-0000-0000-000000000000",
  });
  assert.ok(polled.messages.some((m) => m.sender.name === "Luis M..."));
  assert.ok(!JSON.stringify(polled).includes("Morales"));

  // El comprador ve su nombre completo.
  const buyerPage = await listMessagesForBuyer(buyerProfile.id, purchase.id);
  assert.equal(buyerPage.messages.find((m) => m.sender.role === "BUYER")!.sender.name, "Luis Morales");
});

test("chat: con el contacto revelado, el agente ve el nombre completo del comprador", async () => {
  const { agentUser, agentProfile, buyerUser, buyerProfile, purchase } = await makeNamedLead(LUIS);
  await sendTextMessageAsBuyer({
    buyerUserId: buyerUser.id,
    buyerProfileId: buyerProfile.id,
    leadPurchaseId: purchase.id,
    body: "Hola",
  });
  await revealBuyerContact({ agentProfileId: agentProfile.id, agentUserId: agentUser.id, leadPurchaseId: purchase.id });
  const page = await listMessagesForAgent(agentProfile.id, purchase.id);
  assert.equal(page.messages.find((m) => m.sender.role === "BUYER")!.sender.name, "Luis Morales");
});

test("el aviso guardado para el agente al comprar lleva el nombre protegido", async () => {
  const { agentUser } = await makeNamedLead(LUIS);
  const notice = await prisma.notification.findFirstOrThrow({
    where: { userId: agentUser.id, type: "lead_purchased_agent" },
  });
  assert.match(notice.message, /Luis M\.\.\./);
  assert.doesNotMatch(notice.message, /Morales/);
});
