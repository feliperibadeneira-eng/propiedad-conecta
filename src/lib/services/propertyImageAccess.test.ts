// Quién puede ver los bytes de una foto de propiedad: el agente dueño (solo las
// vigentes) y el administrador (solo fotos de propiedades compartidas en un lead
// con solicitud de devolución, retiradas o no). Corre contra la base local
// aislada, sin mocks.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "crypto";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { purchaseWithCredits, requestRefund } from "./purchase";
import { createProperty } from "./properties";
import { shareProperty } from "./propertyShares";
import { addPropertyImages, retirePropertyImage } from "./propertyImages";
import { getPropertyImageForViewer, type PhotoViewer } from "./propertyImageAccess";

const RUN_ID = Date.now().toString(36);
const createdUserIds: string[] = [];
const createdRequestIds: string[] = [];

async function makeUser(role: "BUYER" | "AGENT" | "ADMIN") {
  const user = await prisma.user.create({
    data: {
      email: `test-photoaccess-${role.toLowerCase()}-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: `${role} de prueba`,
      phone: "0990000000",
      role,
    },
  });
  createdUserIds.push(user.id);
  return user;
}

async function makeAgent() {
  const user = await makeUser("AGENT");
  const profile = await prisma.agentProfile.create({ data: { userId: user.id, creditsBalance: 50 } });
  const viewer: PhotoViewer = { id: user.id, role: "AGENT", agentProfileId: profile.id };
  return { user, profile, viewer };
}

// Un lead comprado por el agente, con una propiedad suya compartida y dos fotos.
async function makeSharedProperty() {
  const agent = await makeAgent();
  const buyerUser = await makeUser("BUYER");
  const buyerProfile = await prisma.buyerProfile.create({ data: { userId: buyerUser.id, contactConsent: true } });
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
    agentUserId: agent.user.id,
    agentProfileId: agent.profile.id,
    requestId: request.id,
  });
  const property = await createProperty(agent.profile.id, {
    operationType: "COMPRAR",
    propertyType: "DEPARTAMENTO",
    title: "Propiedad con fotos",
    price: 100000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 80,
  });
  const [first, second] = await addPropertyImages(agent.profile.id, property.id, [
    { data: new Uint8Array([1, 1, 1]), mimeType: "image/png" },
    { data: new Uint8Array([2, 2, 2]), mimeType: "image/png" },
  ]);
  await shareProperty(agent.profile.id, purchase.id, property.id);
  const buyer: PhotoViewer = { id: buyerUser.id, role: "BUYER", agentProfileId: null };
  return { agent, buyerUser, buyer, purchase, property, first, second };
}

async function askForRefund(s: Awaited<ReturnType<typeof makeSharedProperty>>) {
  await requestRefund({
    agentProfileId: s.agent.profile.id,
    agentUserId: s.agent.user.id,
    leadPurchaseId: s.purchase.id,
    category: "LEAD_QUALITY",
    reason: "Número incorrecto",
  });
}

after(async () => {
  await prisma.refundAudit.deleteMany({
    where: { refundRequest: { leadPurchase: { requestId: { in: createdRequestIds } } } },
  });
  await prisma.propertyRequest.deleteMany({ where: { id: { in: createdRequestIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

async function status(viewer: PhotoViewer, imageId: string) {
  const r = await getPropertyImageForViewer(viewer, imageId);
  return r.ok ? 200 : r.status;
}

test("el agente dueño ve sus fotos vigentes y recibe los bytes originales", async () => {
  const s = await makeSharedProperty();
  const r = await getPropertyImageForViewer(s.agent.viewer, s.first.id);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual([...r.data], [1, 1, 1]);
});

test("una foto que el agente retiró deja de existir para él, aunque conozca su dirección", async () => {
  const s = await makeSharedProperty();
  await retirePropertyImage(s.agent.profile.id, s.property.id, s.second.id);
  assert.equal(await status(s.agent.viewer, s.second.id), 404);
  assert.equal(await status(s.agent.viewer, s.first.id), 200, "la otra sigue a la vista");
});

test("otro agente no ve las fotos de una propiedad ajena", async () => {
  const s = await makeSharedProperty();
  const other = await makeAgent();
  assert.equal(await status(other.viewer, s.first.id), 403);
});

test("el comprador todavía no puede ver las fotos (el acceso llega con el visor)", async () => {
  const s = await makeSharedProperty();
  assert.equal(await status(s.buyer, s.first.id), 403);
});

test("una foto que no existe da 404", async () => {
  const s = await makeSharedProperty();
  assert.equal(await status(s.agent.viewer, randomUUID()), 404);
});

test("el administrador no ve fotos de propiedades que no están en un caso de devolución", async () => {
  const s = await makeSharedProperty(); // compartida, pero sin devolución
  const admin = await makeUser("ADMIN");
  const viewer: PhotoViewer = { id: admin.id, role: "ADMIN", agentProfileId: null };
  assert.equal(await status(viewer, s.first.id), 403);
});

test("con una devolución solicitada, el administrador ve las fotos, también las que el agente retiró", async () => {
  const s = await makeSharedProperty();
  const admin = await makeUser("ADMIN");
  const viewer: PhotoViewer = { id: admin.id, role: "ADMIN", agentProfileId: null };
  await retirePropertyImage(s.agent.profile.id, s.property.id, s.second.id);
  await askForRefund(s);

  const vigente = await getPropertyImageForViewer(viewer, s.first.id);
  const retirada = await getPropertyImageForViewer(viewer, s.second.id);
  assert.equal(vigente.ok, true);
  assert.equal(retirada.ok, true, "la foto retirada se conserva para la revisión");
  if (retirada.ok) assert.deepEqual([...retirada.data], [2, 2, 2], "y son los bytes originales");
});

test("la devolución de un lead no abre las fotos de otras propiedades del agente", async () => {
  const s = await makeSharedProperty();
  const admin = await makeUser("ADMIN");
  const viewer: PhotoViewer = { id: admin.id, role: "ADMIN", agentProfileId: null };
  const notShared = await createProperty(s.agent.profile.id, {
    operationType: "COMPRAR",
    propertyType: "CASA",
    title: "Otra propiedad, nunca compartida",
    price: 90000,
    provincia: "Pichincha",
    ciudad: "Quito",
    squareMeters: 70,
  });
  const [photo] = await addPropertyImages(s.agent.profile.id, notShared.id, [
    { data: new Uint8Array([5, 5, 5]), mimeType: "image/png" },
  ]);
  await askForRefund(s);

  assert.equal(await status(viewer, s.first.id), 200);
  assert.equal(await status(viewer, photo.id), 403);
});
