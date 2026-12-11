// La lista de solicitudes del administrador: filtros, buscador y orden.
import "dotenv/config";
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { listAllRequests } from "./admin";
import { parseAdminRequestFilters } from "../adminRequestFilters";
import { requestCode } from "../requestCode";

const RUN_ID = Date.now().toString(36);
// Una ciudad propia de esta corrida aísla estas pruebas del resto de la base.
const CITY = `Ciudadprueba${RUN_ID}`;
const userIds: string[] = [];
const requestIds: string[] = [];
const ids: Record<string, string> = {};

async function makeRequest(
  key: string,
  data: {
    buyerName: string;
    email: string;
    phone: string;
    status?: "BUSCANDO" | "EN_PROCESO" | "PAUSADA" | "CERRADA";
    operationType?: "COMPRAR" | "ALQUILAR";
    propertyType?: "DEPARTAMENTO" | "CASA";
    sector?: string;
    bedrooms?: number;
    createdAt: Date;
  },
) {
  const user = await prisma.user.create({
    data: {
      email: data.email,
      passwordHash: await hashPassword("test12345"),
      name: data.buyerName,
      phone: data.phone,
      role: "BUYER",
    },
  });
  userIds.push(user.id);
  const profile = await prisma.buyerProfile.create({ data: { userId: user.id, contactConsent: true } });
  const request = await prisma.propertyRequest.create({
    data: {
      buyerId: profile.id,
      operationType: data.operationType ?? "COMPRAR",
      propertyType: data.propertyType ?? "DEPARTAMENTO",
      provincia: "Pichincha",
      ciudad: CITY,
      sector: data.sector,
      bedrooms: data.bedrooms,
      priceMin: 100000,
      priceMax: 150000,
      contactName: data.buyerName,
      contactPhone: data.phone,
      contactPreference: "WHATSAPP",
      dataSharingConsent: true,
      maxAgents: 3,
      leadPrice: 0,
      status: data.status ?? "BUSCANDO",
      createdAt: data.createdAt,
    },
  });
  requestIds.push(request.id);
  ids[key] = request.id;
}

const list = async (params: Record<string, string> = {}) =>
  (await listAllRequests(parseAdminRequestFilters({ ciudad: CITY, ...params }))).map((r) => r.id);

before(async () => {
  await makeRequest("a", {
    buyerName: `Ana Prueba ${RUN_ID}`,
    email: `ana-${RUN_ID}@test.local`,
    phone: "0991110001",
    sector: "Cumbayá",
    bedrooms: 3,
    createdAt: new Date("2026-01-01T10:00:00Z"),
  });
  await makeRequest("b", {
    buyerName: `Beto Prueba ${RUN_ID}`,
    email: `beto-${RUN_ID}@test.local`,
    phone: "0992220002",
    status: "PAUSADA",
    operationType: "ALQUILAR",
    propertyType: "CASA",
    sector: "La Carolina",
    bedrooms: 1,
    createdAt: new Date("2026-02-01T10:00:00Z"),
  });
  await makeRequest("c", {
    buyerName: `Carla Prueba ${RUN_ID}`,
    email: `carla-${RUN_ID}@test.local`,
    phone: "0993330003",
    status: "CERRADA",
    createdAt: new Date("2026-03-01T10:00:00Z"),
  });
});

after(async () => {
  await prisma.propertyRequest.deleteMany({ where: { id: { in: requestIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

test("el formulario con «Todos» (estado vacío) no rompe y devuelve todas", async () => {
  const found = await list({ search: "", status: "", operationType: "", propertyType: "", bedrooms: "" });
  assert.deepEqual(new Set(found), new Set([ids.a, ids.b, ids.c]));
});

test("filtra por estado, operación, tipo, sector y habitaciones", async () => {
  assert.deepEqual(await list({ status: "PAUSADA" }), [ids.b]);
  assert.deepEqual(await list({ operationType: "ALQUILAR" }), [ids.b]);
  assert.deepEqual(await list({ propertyType: "CASA" }), [ids.b]);
  assert.deepEqual(await list({ sector: "carolina" }), [ids.b]);
  assert.deepEqual(await list({ bedrooms: "2" }), [ids.a]);
});

test("un valor inventado en la URL no rompe ni filtra", async () => {
  const found = await list({ status: "NO_EXISTE", sort: "x" });
  assert.equal(found.length, 3);
});

test("el buscador encuentra por nombre, correo y teléfono del comprador", async () => {
  assert.deepEqual(await list({ search: `carla prueba ${RUN_ID}` }), [ids.c]);
  assert.deepEqual(await list({ search: `beto-${RUN_ID}@test` }), [ids.b]);
  assert.deepEqual(await list({ search: "0991110001" }), [ids.a]);
});

test("ordena por más recientes o más antiguas", async () => {
  assert.deepEqual(await list({ sort: "recientes" }), [ids.c, ids.b, ids.a]);
  assert.deepEqual(await list({ sort: "antiguas" }), [ids.a, ids.b, ids.c]);
});

test("el buscador encuentra una solicitud por su código, con o sin «#» y en mayúsculas o minúsculas", async () => {
  const code = requestCode(ids.b);
  for (const search of [code, code.toLowerCase(), `#${code}`, `Solicitud #${code}`]) {
    assert.deepEqual(await list({ search }), [ids.b], search);
  }
  assert.deepEqual(await list({ search: "ffffffff" }), []);
});
