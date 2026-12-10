// «Mi perfil» del comprador: solo cambian sus contactos (teléfono/WhatsApp y
// preferencia). El nombre y el correo de acceso no se tocan, y el cambio llega a
// sus solicitudes activas con un registro de auditoría.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { createRequest } from "./requests";
import { purchaseWithCredits } from "./purchase";
import { getBuyerContact, updateBuyerContact } from "./buyerProfile";
import { buyerContactSchema } from "../validators/profile";
import type { CreateRequestInput } from "../validators/request";

const RUN_ID = Date.now().toString(36);
const createdUserIds: string[] = [];
const createdRequestIds: string[] = [];

async function makeUser(role: "BUYER" | "AGENT", extra: Record<string, unknown> = {}) {
  const user = await prisma.user.create({
    data: {
      email: `test-perfil-${role.toLowerCase()}-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: role === "AGENT" ? "Agente de prueba" : "Luis Morales",
      firstNames: role === "AGENT" ? undefined : "Luis",
      lastNames: role === "AGENT" ? undefined : "Morales",
      phone: "0991111111",
      role,
      ...extra,
    },
  });
  createdUserIds.push(user.id);
  return user;
}

async function makeBuyer() {
  const user = await makeUser("BUYER");
  const profile = await prisma.buyerProfile.create({
    data: { userId: user.id, whatsapp: "0991111111", contactConsent: true },
  });
  return { user, profile };
}

function input(): CreateRequestInput {
  return {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    provincia: "Pichincha",
    ciudad: "Quito",
    priceMin: 100000,
    priceMax: 150000,
    contactPhone: "0991111111",
    contactPreference: "WHATSAPP",
    maxAgents: 3,
  };
}

async function newRequest(buyerProfileId: string) {
  const request = await createRequest(buyerProfileId, input());
  createdRequestIds.push(request.id);
  return request;
}

after(async () => {
  await prisma.refundAudit.deleteMany({
    where: { refundRequest: { leadPurchase: { requestId: { in: createdRequestIds } } } },
  });
  await prisma.propertyRequest.deleteMany({ where: { id: { in: createdRequestIds } } });
  await prisma.auditLog.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

test("getBuyerContact devuelve el teléfono y la preferencia guardados", async () => {
  const { profile } = await makeBuyer();
  assert.deepEqual(await getBuyerContact(profile.id), {
    phone: "0991111111",
    contactPreference: "WHATSAPP",
  });
});

test("getBuyerContact usa el teléfono de la cuenta si el perfil no tiene uno", async () => {
  const user = await makeUser("BUYER");
  const profile = await prisma.buyerProfile.create({ data: { userId: user.id, contactConsent: true } });
  assert.equal((await getBuyerContact(profile.id)).phone, "0991111111");
});

test("cambiar el contacto actualiza la cuenta y las solicitudes activas, sin tocar el nombre ni el correo", async () => {
  const { user, profile } = await makeBuyer();
  const buscando = await newRequest(profile.id);
  const pausada = await newRequest(profile.id);
  await prisma.propertyRequest.update({ where: { id: pausada.id }, data: { status: "PAUSADA" } });

  const result = await updateBuyerContact({
    userId: user.id,
    buyerProfileId: profile.id,
    phone: "0987654321",
    contactPreference: "LLAMADA",
  });
  assert.deepEqual(result, { changed: true, requestsUpdated: 2, requestsKept: 0 });

  const account = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.equal(account.phone, "0987654321");
  assert.equal(account.name, "Luis Morales");
  assert.equal(account.firstNames, "Luis");
  assert.equal(account.lastNames, "Morales");
  assert.equal(account.email, user.email);
  assert.equal(account.role, "BUYER");

  const saved = await prisma.buyerProfile.findUniqueOrThrow({ where: { id: profile.id } });
  assert.equal(saved.whatsapp, "0987654321");
  assert.equal(saved.contactPreference, "LLAMADA");

  for (const id of [buscando.id, pausada.id]) {
    const r = await prisma.propertyRequest.findUniqueOrThrow({ where: { id } });
    assert.equal(r.contactPhone, "0987654321");
    assert.equal(r.contactPreference, "LLAMADA");
    assert.equal(r.contactName, "Luis Morales", "el nombre de la solicitud no cambia");
  }
});

test("una solicitud cerrada conserva el contacto que tenía", async () => {
  const { user, profile } = await makeBuyer();
  const cerrada = await newRequest(profile.id);
  await prisma.propertyRequest.update({ where: { id: cerrada.id }, data: { status: "CERRADA" } });

  const result = await updateBuyerContact({
    userId: user.id,
    buyerProfileId: profile.id,
    phone: "0987654321",
    contactPreference: "WHATSAPP",
  });
  assert.equal(result.requestsUpdated, 0);
  const r = await prisma.propertyRequest.findUniqueOrThrow({ where: { id: cerrada.id } });
  assert.equal(r.contactPhone, "0991111111");
});

test("una solicitud con una devolución en revisión conserva el número que se llamó", async () => {
  const { user, profile } = await makeBuyer();
  const agent = await makeUser("AGENT");
  const agentProfile = await prisma.agentProfile.create({ data: { userId: agent.id, creditsBalance: 50 } });
  const enRevision = await newRequest(profile.id);
  const libre = await newRequest(profile.id);
  const purchase = await purchaseWithCredits({
    agentUserId: agent.id,
    agentProfileId: agentProfile.id,
    requestId: enRevision.id,
  });
  await prisma.leadPurchase.update({ where: { id: purchase.id }, data: { status: "REFUND_REQUESTED" } });

  const result = await updateBuyerContact({
    userId: user.id,
    buyerProfileId: profile.id,
    phone: "0987654321",
    contactPreference: "WHATSAPP",
  });
  assert.deepEqual(result, { changed: true, requestsUpdated: 1, requestsKept: 1 });
  assert.equal((await prisma.propertyRequest.findUniqueOrThrow({ where: { id: enRevision.id } })).contactPhone, "0991111111");
  assert.equal((await prisma.propertyRequest.findUniqueOrThrow({ where: { id: libre.id } })).contactPhone, "0987654321");
});

test("el cambio queda anotado en el registro de auditoría con el dato anterior", async () => {
  const { user, profile } = await makeBuyer();
  await newRequest(profile.id);
  await updateBuyerContact({
    userId: user.id,
    buyerProfileId: profile.id,
    phone: "0987654321",
    contactPreference: "EMAIL",
  });
  const entry = await prisma.auditLog.findFirstOrThrow({
    where: { userId: user.id, action: "BUYER_CONTACT_UPDATED" },
  });
  assert.equal(entry.entityType, "BuyerProfile");
  assert.equal(entry.entityId, profile.id);
  assert.deepEqual(entry.metadata, {
    phoneBefore: "0991111111",
    phoneAfter: "0987654321",
    preferenceBefore: "WHATSAPP",
    preferenceAfter: "EMAIL",
    requestsUpdated: 1,
    requestsKept: 0,
  });
});

test("guardar los mismos datos no cambia nada ni deja registro", async () => {
  const { user, profile } = await makeBuyer();
  const result = await updateBuyerContact({
    userId: user.id,
    buyerProfileId: profile.id,
    phone: "0991111111",
    contactPreference: "WHATSAPP",
  });
  assert.deepEqual(result, { changed: false, requestsUpdated: 0, requestsKept: 0 });
  assert.equal(await prisma.auditLog.count({ where: { userId: user.id, action: "BUYER_CONTACT_UPDATED" } }), 0);
});

test("solo se cambia el perfil propio: otro usuario no puede tocar el de alguien más", async () => {
  const { profile } = await makeBuyer();
  const other = await makeBuyer();
  await assert.rejects(() =>
    updateBuyerContact({
      userId: other.user.id,
      buyerProfileId: profile.id,
      phone: "0987654321",
      contactPreference: "WHATSAPP",
    }),
  );
  assert.equal((await getBuyerContact(profile.id)).phone, "0991111111");
});

test("el agente que ya tiene el contacto ve el teléfono nuevo", async () => {
  const { user, profile } = await makeBuyer();
  const agent = await makeUser("AGENT");
  const agentProfile = await prisma.agentProfile.create({ data: { userId: agent.id, creditsBalance: 50 } });
  const request = await newRequest(profile.id);
  await purchaseWithCredits({ agentUserId: agent.id, agentProfileId: agentProfile.id, requestId: request.id });

  await updateBuyerContact({
    userId: user.id,
    buyerProfileId: profile.id,
    phone: "0987654321",
    contactPreference: "WHATSAPP",
  });
  const saved = await prisma.propertyRequest.findUniqueOrThrow({ where: { id: request.id } });
  assert.equal(saved.contactPhone, "0987654321");
});

test("el validador exige un teléfono válido y una preferencia conocida", () => {
  assert.equal(buyerContactSchema.safeParse({ phone: "0987654321", contactPreference: "LLAMADA" }).success, true);
  assert.equal(buyerContactSchema.safeParse({ phone: " 0987654321 ", contactPreference: "LLAMADA" }).data?.phone, "0987654321");
  assert.equal(buyerContactSchema.safeParse({ phone: "123", contactPreference: "LLAMADA" }).success, false);
  assert.equal(buyerContactSchema.safeParse({ phone: "0987654321", contactPreference: "PALOMA" }).success, false);
  // El nombre y el correo no son parte de este formulario: si llegan, se ignoran.
  const parsed = buyerContactSchema.safeParse({
    phone: "0987654321",
    contactPreference: "LLAMADA",
    name: "Otro Nombre",
    email: "otro@example.com",
  });
  assert.equal(parsed.success, true);
  assert.deepEqual(Object.keys(parsed.data!).sort(), ["contactPreference", "phone"]);
});
