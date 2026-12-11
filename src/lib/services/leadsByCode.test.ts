// Buscar una solicitud por su código en el marketplace del agente.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { findOwnPurchaseByRequestCode, getAvailableRequestsForAgent } from "./leads";
import { purchaseWithCredits } from "./purchase";
import { requestCode } from "../requestCode";

const RUN_ID = Date.now().toString(36);
// Una ciudad propia de esta corrida aísla estas pruebas del resto de la base.
const CITY = `Ciudadcodigo${RUN_ID}`;
const userIds: string[] = [];
const requestIds: string[] = [];

async function makeAgent(creditsBalance = 100) {
  const user = await prisma.user.create({
    data: {
      email: `test-bycode-agent-${RUN_ID}-${userIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Agente de prueba",
      phone: "0990000000",
      role: "AGENT",
    },
  });
  userIds.push(user.id);
  const profile = await prisma.agentProfile.create({ data: { userId: user.id, creditsBalance } });
  return { user, profile };
}

async function makeRequest(id?: string) {
  const user = await prisma.user.create({
    data: {
      email: `test-bycode-buyer-${RUN_ID}-${userIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Comprador de prueba",
      phone: "0991234567",
      role: "BUYER",
    },
  });
  userIds.push(user.id);
  const profile = await prisma.buyerProfile.create({ data: { userId: user.id, contactConsent: true } });
  const request = await prisma.propertyRequest.create({
    data: {
      ...(id ? { id } : {}),
      buyerId: profile.id,
      operationType: "ALQUILAR",
      propertyType: "DEPARTAMENTO",
      provincia: "Pichincha",
      ciudad: CITY,
      priceMin: 300,
      priceMax: 500,
      contactName: "Nombre Privado",
      contactPhone: "0999999999",
      contactPreference: "WHATSAPP",
      dataSharingConsent: true,
      maxAgents: 3,
      leadPrice: 0,
    },
  });
  requestIds.push(request.id);
  return request;
}

after(async () => {
  await prisma.propertyRequest.deleteMany({ where: { id: { in: requestIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

const search = (agentProfileId: string, code?: string) =>
  getAvailableRequestsForAgent(agentProfileId, null, { ciudad: CITY, code }, "recientes");

test("buscar por código devuelve esa solicitud y nada más; sin código, todas las de la ciudad", async () => {
  const agent = await makeAgent();
  const one = await makeRequest();
  const two = await makeRequest();

  const all = (await search(agent.profile.id)).map((r) => r.id);
  assert.ok(all.includes(one.id) && all.includes(two.id));

  const found = await search(agent.profile.id, requestCode(one.id).toLowerCase());
  assert.deepEqual(found.map((r) => r.id), [one.id]);
});

test("el código busca por el COMIENZO del id, no por cualquier parte", async () => {
  const agent = await makeAgent();
  const prefix = randomUUID().slice(0, 8);
  const starts = await makeRequest(`${prefix}-0000-4000-8000-000000000001`);
  // Lleva el mismo texto, pero en el medio del id: no debe aparecer.
  await makeRequest(`00000000-${prefix}-4000-8000-000000000002`);

  assert.deepEqual((await search(agent.profile.id, prefix)).map((r) => r.id), [starts.id]);
});

test("un código que no existe no devuelve nada", async () => {
  const agent = await makeAgent();
  await makeRequest();
  assert.deepEqual(await search(agent.profile.id, "ffffffff"), []);
});

test("una solicitud ya desbloqueada por el agente no sale al buscarla, y se le indica dónde está", async () => {
  const agent = await makeAgent();
  const request = await makeRequest();
  await purchaseWithCredits({
    agentUserId: agent.user.id,
    agentProfileId: agent.profile.id,
    requestId: request.id,
  });
  const code = requestCode(request.id).toLowerCase();

  assert.deepEqual(await search(agent.profile.id, code), []);
  const own = await findOwnPurchaseByRequestCode(agent.profile.id, code);
  assert.equal(own?.requestId, request.id);
});

test("buscar el código de una compra ajena no revela nada: solo se miran las compras del propio agente", async () => {
  const buyer = await makeAgent();
  const stranger = await makeAgent();
  const request = await makeRequest();
  await purchaseWithCredits({
    agentUserId: buyer.user.id,
    agentProfileId: buyer.profile.id,
    requestId: request.id,
  });
  const code = requestCode(request.id).toLowerCase();

  assert.equal(await findOwnPurchaseByRequestCode(stranger.profile.id, code), null);
  // A quien no la compró, la solicitud (con cupo libre) sí le aparece.
  assert.deepEqual((await search(stranger.profile.id, code)).map((r) => r.id), [request.id]);
});

test("una solicitud sin cupos libres no aparece al buscarla por código", async () => {
  const [a1, a2, a3, watcher] = [await makeAgent(), await makeAgent(), await makeAgent(), await makeAgent()];
  const request = await makeRequest(); // maxAgents = 3
  for (const a of [a1, a2, a3]) {
    await purchaseWithCredits({ agentUserId: a.user.id, agentProfileId: a.profile.id, requestId: request.id });
  }
  assert.deepEqual(await search(watcher.profile.id, requestCode(request.id).toLowerCase()), []);
});
