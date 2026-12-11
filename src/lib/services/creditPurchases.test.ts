// Tests de las reglas críticas de compra de créditos con pago manual
// (sección 11). Mismo enfoque que purchase.test.ts: corren contra la base
// de datos real de desarrollo, sin mocks, con datos propios que se
// limpian al final.
import "dotenv/config";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db";
import { hashPassword } from "../password";
import {
  createCreditPurchaseRequest,
  listCreditPurchasesForAgent,
  approveCreditPurchase,
  rejectCreditPurchase,
} from "./creditPurchases";
import { getCreditPackage, getCreditPackages } from "./creditPackages";
import { PurchaseError } from "./purchase";

const RUN_ID = Date.now().toString(36);
const createdUserIds: string[] = [];
const FAKE_RECEIPT = { data: new Uint8Array([1, 2, 3]), mimeType: "image/png" };

async function makeAgent() {
  const user = await prisma.user.create({
    data: {
      email: `test-cp-agent-${RUN_ID}-${createdUserIds.length}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Agente de prueba",
      phone: "0990000000",
      role: "AGENT",
    },
  });
  createdUserIds.push(user.id);
  const profile = await prisma.agentProfile.create({
    data: { userId: user.id, creditsBalance: 0 },
  });
  return { user, profile };
}

async function makeAdmin() {
  const user = await prisma.user.create({
    data: {
      email: `test-cp-admin-${RUN_ID}@test.local`,
      passwordHash: await hashPassword("test12345"),
      name: "Admin de prueba",
      role: "ADMIN",
    },
  });
  createdUserIds.push(user.id);
  return user;
}

let agent: Awaited<ReturnType<typeof makeAgent>>;
let otherAgent: Awaited<ReturnType<typeof makeAgent>>;
let admin: Awaited<ReturnType<typeof makeAdmin>>;

before(async () => {
  agent = await makeAgent();
  otherAgent = await makeAgent();
  admin = await makeAdmin();
});

after(async () => {
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

// Fija varios ajustes de Configuración mientras corre `fn` y los deja como
// estaban (con su fila, o sin ella) pase lo que pase.
async function withSettings(values: Record<string, string>, fn: () => Promise<void>) {
  const keys = Object.keys(values);
  const previous = await prisma.adminSetting.findMany({ where: { key: { in: keys } } });
  for (const [key, value] of Object.entries(values)) {
    await prisma.adminSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }
  try {
    await fn();
  } finally {
    for (const key of keys) {
      const before = previous.find((r) => r.key === key);
      if (before) {
        await prisma.adminSetting.update({ where: { key }, data: { value: before.value } });
      } else {
        await prisma.adminSetting.deleteMany({ where: { key } });
      }
    }
  }
}

test("crear una solicitud de compra de créditos (paquete Starter)", async () => {
  const before = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
  const req = await createCreditPurchaseRequest(agent.profile.id, "STARTER", FAKE_RECEIPT);
  assert.equal(req.status, "PENDING");
  const starter = await getCreditPackage("STARTER");
  assert.equal(req.credits, starter.credits);
  assert.equal(Number(req.amount), starter.price);

  // Regla 13: crear la solicitud, por sí sola, no toca el saldo.
  const after = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
  assert.equal(after.creditsBalance, before.creditsBalance);
});

test("crear solicitudes de compra para cada paquete (Starter/Pro/Premium)", async () => {
  for (const key of ["STARTER", "PRO", "PREMIUM"] as const) {
    const req = await createCreditPurchaseRequest(otherAgent.profile.id, key, FAKE_RECEIPT);
    assert.equal(req.package, key);
    assert.equal(req.credits, (await getCreditPackage(key)).credits);
  }
  const requests = await listCreditPurchasesForAgent(otherAgent.profile.id);
  assert.equal(requests.length, 3);
});

test("un pago PENDING no acredita créditos", async () => {
  const req = await createCreditPurchaseRequest(agent.profile.id, "PRO", FAKE_RECEIPT);
  const profile = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
  assert.equal(profile.creditsBalance, 0);
  assert.equal(req.status, "PENDING");
});

test("un agente no puede aprobar sus propios pagos", async () => {
  const req = await createCreditPurchaseRequest(agent.profile.id, "STARTER", FAKE_RECEIPT);
  await assert.rejects(
    () => approveCreditPurchase(agent.user.id, req.id),
    PurchaseError,
  );
  const stillPending = await prisma.creditPurchaseRequest.findUniqueOrThrow({ where: { id: req.id } });
  assert.equal(stillPending.status, "PENDING");
});

test("un usuario no administrador no puede aprobar pagos", async () => {
  const req = await createCreditPurchaseRequest(agent.profile.id, "STARTER", FAKE_RECEIPT);
  // otherAgent tampoco es admin, y ni siquiera es el dueño del pago.
  await assert.rejects(
    () => approveCreditPurchase(otherAgent.user.id, req.id),
    PurchaseError,
  );
});

test("un administrador puede aprobar y acredita exactamente los créditos del paquete", async () => {
  const before = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
  const req = await createCreditPurchaseRequest(agent.profile.id, "PREMIUM", FAKE_RECEIPT);

  const approved = await approveCreditPurchase(admin.id, req.id);
  assert.equal(approved.status, "APPROVED");
  assert.equal(approved.reviewedBy, admin.id);
  assert.ok(approved.reviewedAt);

  const after = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
  const premium = await getCreditPackage("PREMIUM");
  assert.equal(after.creditsBalance, before.creditsBalance + premium.credits);

  // El ledger registra correctamente la compra.
  const entry = await prisma.creditLedgerEntry.findFirst({
    where: { creditPurchaseRequestId: req.id },
  });
  assert.ok(entry);
  assert.equal(entry!.amount, premium.credits);
  assert.equal(entry!.balanceAfter, after.creditsBalance);
  assert.match(entry!.description ?? "", /Premium/);
});

test("aprobar dos veces no duplica los créditos", async () => {
  const req = await createCreditPurchaseRequest(agent.profile.id, "STARTER", FAKE_RECEIPT);
  await approveCreditPurchase(admin.id, req.id);
  const afterFirst = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });

  await assert.rejects(
    () => approveCreditPurchase(admin.id, req.id),
    PurchaseError,
  );
  const afterSecond = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
  assert.equal(afterSecond.creditsBalance, afterFirst.creditsBalance);
});

test("rechazar no acredita créditos", async () => {
  const before = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
  const req = await createCreditPurchaseRequest(agent.profile.id, "PRO", FAKE_RECEIPT);

  const rejected = await rejectCreditPurchase(admin.id, req.id, "Comprobante ilegible");
  assert.equal(rejected.status, "REJECTED");
  assert.equal(rejected.rejectionReason, "Comprobante ilegible");

  const after = await prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } });
  assert.equal(after.creditsBalance, before.creditsBalance);
});

test("el balance del agente siempre coincide con la suma de su ledger", async () => {
  const [profile, entries] = await Promise.all([
    prisma.agentProfile.findUniqueOrThrow({ where: { id: agent.profile.id } }),
    prisma.creditLedgerEntry.findMany({ where: { agentId: agent.profile.id } }),
  ]);
  const sum = entries.reduce((acc, e) => acc + e.amount, 0);
  assert.equal(profile.creditsBalance, sum);
});

test("el agente puede ver su historial de compras", async () => {
  const history = await listCreditPurchasesForAgent(agent.profile.id);
  assert.ok(history.length > 0);
  assert.ok(history.every((h) => h.agentId === agent.profile.id));
});

// ---------- Paquetes editables por el administrador ----------

test("sin cambios en Configuración, los paquetes valen lo de fábrica", async () => {
  const packages = await getCreditPackages();
  assert.deepEqual(
    [packages.STARTER, packages.PRO, packages.PREMIUM].map((p) => [p.name, p.price, p.credits]),
    [
      ["Starter", 10, 10],
      ["Pro", 40, 50],
      ["Premium", 75, 100],
    ],
  );
  assert.equal(packages.PRO.popular, true);
  assert.equal(packages.STARTER.popular, false);
});

test("el precio y los créditos que fija el administrador son los de las compras nuevas", async () => {
  await withSettings({ package_pro_price: "45", package_pro_credits: "60" }, async () => {
    const pro = await getCreditPackage("PRO");
    assert.equal(pro.price, 45);
    assert.equal(pro.credits, 60);
    const req = await createCreditPurchaseRequest(agent.profile.id, "PRO", FAKE_RECEIPT);
    assert.equal(Number(req.amount), 45);
    assert.equal(req.credits, 60);
  });
});

test("una compra ya enviada conserva su precio y créditos aunque el administrador los cambie después", async () => {
  const req = await createCreditPurchaseRequest(otherAgent.profile.id, "PRO", FAKE_RECEIPT);
  const before = await prisma.agentProfile.findUniqueOrThrow({ where: { id: otherAgent.profile.id } });
  assert.equal(req.credits, 50);

  await withSettings({ package_pro_price: "99", package_pro_credits: "500" }, async () => {
    await approveCreditPurchase(admin.id, req.id);
  });

  const after = await prisma.agentProfile.findUniqueOrThrow({ where: { id: otherAgent.profile.id } });
  assert.equal(after.creditsBalance, before.creditsBalance + 50, "se acreditan los 50 que pidió, no los 500 de ahora");
  const saved = await prisma.creditPurchaseRequest.findUniqueOrThrow({ where: { id: req.id } });
  assert.equal(Number(saved.amount), 40);
  assert.equal(saved.credits, 50);
});

test("un valor guardado que no sirve vuelve al de fábrica (no rompe la pantalla de compra)", async () => {
  await withSettings(
    { package_starter_price: "abc", package_starter_credits: "-3", package_premium_price: "0", package_premium_credits: "1.5" },
    async () => {
      const packages = await getCreditPackages();
      assert.equal(packages.STARTER.price, 10);
      assert.equal(packages.STARTER.credits, 10);
      assert.equal(packages.PREMIUM.price, 75);
      assert.equal(packages.PREMIUM.credits, 100);
    },
  );
});

test("si el precio cambió desde que el agente lo vio, la solicitud no se crea con valores distintos a los que pagó", async () => {
  const countBefore = (await listCreditPurchasesForAgent(agent.profile.id)).length;
  // El agente vio Pro a $40 y 50 créditos; el administrador lo subió a $45.
  await withSettings({ package_pro_price: "45" }, async () => {
    await assert.rejects(
      createCreditPurchaseRequest(agent.profile.id, "PRO", FAKE_RECEIPT, { price: 40, credits: 50 }),
      (e: unknown) => e instanceof PurchaseError && /cambiaron/.test(e.message),
    );
  });
  assert.equal((await listCreditPurchasesForAgent(agent.profile.id)).length, countBefore);

  // Con lo que se ve hoy, sí se crea.
  const req = await createCreditPurchaseRequest(agent.profile.id, "PRO", FAKE_RECEIPT, { price: 40, credits: 50 });
  assert.equal(Number(req.amount), 40);
});
