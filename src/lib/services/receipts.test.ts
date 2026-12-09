// Acceso a comprobantes de pago y registro de accesos administrativos.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { generateRandomPassword } from "../secrets";
import { sampleImage } from "../testFiles";
import { openReceipt } from "./receipts";

const RUN = Date.now().toString(36);
const users: string[] = [];

async function makeViewer(role: "ADMIN" | "AGENT" | "BUYER") {
  const user = await prisma.user.create({
    data: {
      email: `recibo-${RUN}-${users.length}@test.local`,
      passwordHash: await hashPassword(generateRandomPassword()),
      name: "Usuario de prueba",
      role,
    },
  });
  users.push(user.id);
  const profile =
    role === "AGENT" ? await prisma.agentProfile.create({ data: { userId: user.id } }) : null;
  return { id: user.id, role, agentProfileId: profile?.id ?? null };
}

async function makeReceipt() {
  const owner = await makeViewer("AGENT");
  const image = await sampleImage("png");
  const purchase = await prisma.creditPurchaseRequest.create({
    data: {
      agentId: owner.agentProfileId!,
      package: (await prisma.$queryRaw<{ v: string }[]>`
        SELECT unnest(enum_range(NULL::"CreditPackageType"))::text AS v LIMIT 1`)[0].v as never,
      amount: 10,
      credits: 5,
      receiptImageData: image,
      receiptImageMimeType: "image/png",
    },
  });
  return { owner, purchase, image };
}

const accesses = (purchaseId: string) =>
  prisma.auditLog.findMany({ where: { action: "RECEIPT_ACCESSED", entityId: purchaseId } });

after(async () => {
  await prisma.auditLog.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

test("cada acceso administrativo queda registrado", async () => {
  const { purchase, image } = await makeReceipt();
  const admin = await makeViewer("ADMIN");
  for (let i = 0; i < 2; i++) {
    const result = await openReceipt(admin, purchase.id);
    assert.equal(result.status, 200);
    assert.deepEqual(Buffer.from((result as { data: Uint8Array }).data), Buffer.from(image));
  }
  const logs = await accesses(purchase.id);
  assert.equal(logs.length, 2);
  assert.ok(logs.every((l) => l.userId === admin.id));
});

test("el agente dueño lo ve sin generar un acceso administrativo", async () => {
  const { owner, purchase } = await makeReceipt();
  assert.equal((await openReceipt(owner, purchase.id)).status, 200);
  assert.equal((await accesses(purchase.id)).length, 0);
});

test("otros usuarios no lo ven y no se registra nada", async () => {
  const { purchase } = await makeReceipt();
  for (const viewer of [await makeViewer("AGENT"), await makeViewer("BUYER")]) {
    assert.deepEqual(await openReceipt(viewer, purchase.id), { status: 403 });
  }
  assert.deepEqual(await openReceipt(await makeViewer("ADMIN"), "no-existe"), { status: 404 });
  assert.equal((await accesses(purchase.id)).length, 0);
});

test("si el acceso administrativo no puede registrarse, no se entrega", async () => {
  const { purchase } = await makeReceipt();
  const admin = await makeViewer("ADMIN");
  await assert.rejects(
    openReceipt(admin, purchase.id, async () => {
      throw new Error("sin auditoría");
    }),
    /sin auditoría/,
  );
});
