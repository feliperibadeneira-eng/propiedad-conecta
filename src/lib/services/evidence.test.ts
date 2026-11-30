// Evidencias: permisos, límites, eliminación y fallos del almacenamiento.
// Usa una base local y una carpeta temporal.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "../db";
import { hashPassword } from "../password";
import { generateRandomPassword } from "../secrets";
import { createLocalStorage } from "../storage/local";
import {
  getEvidenceStorage,
  isEvidenceStorageAvailable,
  StorageNotConfiguredError,
  type EvidenceStorage,
} from "../storage";
import { EVIDENCE_MAX_FILE_BYTES } from "../fileRules";
import { sampleImage, samplePdf } from "../testFiles";
import { createRequest } from "./requests";
import {
  approveRefund,
  completeRefundAudit,
  purchaseWithCredits,
  requestRefund,
  updateRefundAuditChecklist,
} from "./purchase";
import {
  deleteEvidence,
  EvidenceError,
  listEvidenceForAgent,
  openEvidenceForDownload,
  uploadEvidence,
} from "./evidence";
import { listRefundRequests } from "./admin";
import { countPendingAppeals } from "./appealsGuard";

const RUN = Date.now().toString(36);
const users: string[] = [];
const directory = mkdtempSync(join(tmpdir(), "evidencias-"));
const storage = createLocalStorage(directory);

async function makeUser(role: "ADMIN" | "AGENT" | "BUYER") {
  const user = await prisma.user.create({
    data: {
      email: `evid-${RUN}-${users.length}@test.local`,
      passwordHash: await hashPassword(generateRandomPassword()),
      name: `Prueba ${role}`,
      phone: "0990000000",
      role,
    },
  });
  users.push(user.id);
  return user;
}

async function makeAgent() {
  const user = await makeUser("AGENT");
  const profile = await prisma.agentProfile.create({
    data: { userId: user.id, creditsBalance: 100 },
  });
  return { user, profile };
}

async function makeCase() {
  const buyer = await makeUser("BUYER");
  const buyerProfile = await prisma.buyerProfile.create({ data: { userId: buyer.id } });
  const request = await createRequest(buyerProfile.id, {
    operationType: "ALQUILAR",
    propertyType: "CASA",
    provincia: "Pichincha",
    ciudad: "Quito",
    priceMin: 100,
    priceMax: 500,
    contactName: "Comprador",
    contactPhone: "0991111111",
    contactPreference: "WHATSAPP",
    maxAgents: 3,
  });
  const agent = await makeAgent();
  const admin = await makeUser("ADMIN");
  const purchase = await purchaseWithCredits({
    agentUserId: agent.user.id,
    agentProfileId: agent.profile.id,
    requestId: request.id,
  });
  const refund = await requestRefund({
    agentProfileId: agent.profile.id,
    agentUserId: agent.user.id,
    leadPurchaseId: purchase.id,
    category: "LEAD_QUALITY",
    reason: "Número equivocado",
  });
  return { buyer, agent, admin, purchase, refund };
}

type Case = Awaited<ReturnType<typeof makeCase>>;

async function upload(
  c: Case,
  opts: { bytes?: Uint8Array; name?: string; type?: string; storage?: EvidenceStorage } = {},
) {
  return uploadEvidence(
    {
      agentUserId: c.agent.user.id,
      agentProfileId: c.agent.profile.id,
      refundRequestId: c.refund.id,
      fileName: opts.name ?? "prueba.pdf",
      declaredType: opts.type ?? "application/pdf",
      bytes: opts.bytes ?? samplePdf(),
    },
    opts.storage ?? storage,
  );
}

async function resolveCase(c: Case) {
  await updateRefundAuditChecklist({
    refundRequestId: c.refund.id,
    patch: {
      reviewedClaimInfo: true,
      reviewedOriginalRequest: true,
      reviewedConversation: true,
      reviewedOperationHistory: true,
      reviewedContactReveal: true,
      reviewedPaymentAndCredits: true,
    },
  });
  await completeRefundAudit({ refundRequestId: c.refund.id, adminUserId: c.admin.id });
  await approveRefund({
    adminUserId: c.admin.id,
    refundRequestId: c.refund.id,
    decisionReason: "Verificado",
  });
}

const asAdmin = (c: Case) => ({ id: c.admin.id, role: "ADMIN" as const, agentProfileId: null });
const asOwner = (c: Case) => ({
  id: c.agent.user.id,
  role: "AGENT" as const,
  agentProfileId: c.agent.profile.id,
});
const row = (id: string) => prisma.evidenceFile.findUniqueOrThrow({ where: { id } });
const remove = (c: Case, evidenceId: string, s: EvidenceStorage = storage) =>
  deleteEvidence(
    { adminUserId: c.admin.id, evidenceId, reason: "Revisión terminada", confirmed: true },
    s,
  );
const status = (code: number) => (e: unknown) => e instanceof EvidenceError && e.status === code;

// La base local de `prisma dev` (PGlite) tiene una sola sesión: no ejerce los
// bloqueos de fila y mezcla consultas paralelas. Las pruebas con consultas
// realmente simultáneas necesitan un PostgreSQL real.
async function singleSessionDatabase() {
  const [{ version }] = await prisma.$queryRaw<{ version: string }[]>`SELECT version()`;
  return version.includes("wasm32");
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

after(async () => {
  const profiles = await prisma.agentProfile.findMany({ where: { userId: { in: users } } });
  const purchases = await prisma.leadPurchase.findMany({
    where: { agentId: { in: profiles.map((p) => p.id) } },
  });
  const requests = await prisma.refundRequest.findMany({
    where: { leadPurchaseId: { in: purchases.map((p) => p.id) } },
  });
  const ids = requests.map((r) => r.id);
  await prisma.evidenceFile.deleteMany({ where: { refundRequestId: { in: ids } } });
  await prisma.refundAudit.deleteMany({ where: { refundRequestId: { in: ids } } });
  await prisma.propertyRequest.deleteMany({
    where: { id: { in: purchases.map((p) => p.requestId) } },
  });
  await prisma.auditLog.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
  rmSync(directory, { recursive: true, force: true });
});

// ---------- Configuración ----------

test("en producción y en Vercel no hay almacenamiento ni alternativa temporal", () => {
  for (const env of [{ NODE_ENV: "production" }, { VERCEL_ENV: "preview" }, { VERCEL: "1" }]) {
    assert.equal(isEvidenceStorageAvailable(env), false);
    assert.throws(() => getEvidenceStorage(env), StorageNotConfiguredError);
  }
  assert.equal(isEvidenceStorageAvailable({ NODE_ENV: "development" }), true);
});

test("el adaptador local rechaza claves fuera de su carpeta", async () => {
  for (const key of ["../x.pdf", "evidence/../../x.pdf", "/etc/passwd"]) {
    await assert.rejects(storage.get(key));
    await assert.rejects(storage.delete(key));
  }
});

test("si aparece un modelo de apelaciones, el borrado de evidencias debe consultarlo", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const model = schema.match(/^model (\w*Appeal\w*) /m)?.[1];
  if (!model) return;
  const guard = readFileSync("src/lib/services/appealsGuard.ts", "utf8");
  const delegate = model[0].toLowerCase() + model.slice(1);
  assert.ok(guard.includes(`.${delegate}.`), `countPendingAppeals debe consultar ${model}`);
});

test("hoy no existen apelaciones pendientes", async () => {
  assert.equal(await countPendingAppeals(prisma, "cualquiera"), 0);
});

// ---------- Carga ----------

test("sube una evidencia y registra metadatos, huella y auditoría", async () => {
  const c = await makeCase();
  const { id } = await upload(c, { name: "../comprobante.pdf" });
  const file = await row(id);
  assert.equal(file.status, "AVAILABLE");
  assert.equal(file.scanStatus, "NOT_SCANNED");
  assert.equal(file.originalName, "comprobante.pdf");
  assert.equal(file.uploadedByUserId, c.agent.user.id);
  assert.match(file.sha256, /^[0-9a-f]{64}$/);
  assert.match(file.storageKey!, /^evidence\/[0-9a-f-]{36}\.pdf$/);
  assert.equal(await storage.exists(file.storageKey!), true);
  assert.equal(
    await prisma.auditLog.count({ where: { action: "EVIDENCE_UPLOADED", entityId: c.refund.id } }),
    1,
  );
});

test("una imagen se guarda recodificada y se descarga íntegra", async () => {
  const c = await makeCase();
  const image = await sampleImage("jpeg");
  const withTail = new Uint8Array([...image, ...Buffer.from("<script>alert(1)</script>")]);
  const { id } = await upload(c, { bytes: withTail, name: "foto.jpg", type: "image/jpeg" });
  const file = await openEvidenceForDownload(asOwner(c), id, storage);
  assert.equal(file.mimeType, "image/jpeg");
  assert.ok(!Buffer.from(file.data).includes("<script>"));
});

test("un archivo no permitido no se guarda ni crea registro", async () => {
  const c = await makeCase();
  await assert.rejects(
    upload(c, { bytes: new Uint8Array(Buffer.from("<svg/>")), name: "a.png", type: "image/png" }),
    status(400),
  );
  await assert.rejects(
    upload(c, { bytes: samplePdf("", EVIDENCE_MAX_FILE_BYTES + 1) }),
    status(400),
  );
  assert.equal(await prisma.evidenceFile.count({ where: { refundRequestId: c.refund.id } }), 0);
});

test("otro agente no puede adjuntar a una solicitud ajena", async () => {
  const c = await makeCase();
  const other = await makeAgent();
  await assert.rejects(upload({ ...c, agent: other }), status(404));
});

test("no se puede adjuntar a una solicitud ya resuelta", async () => {
  const c = await makeCase();
  await resolveCase(c);
  await assert.rejects(upload(c), status(409));
});

test("máximo 5 archivos por solicitud, contando las cargas en curso", async () => {
  const c = await makeCase();
  const running: { release: () => void; done: Promise<unknown> }[] = [];
  for (let i = 0; i < 5; i++) {
    const arrived = gate();
    const release = gate();
    const done = upload(c, {
      storage: {
        ...storage,
        put: async (...args) => {
          arrived.open();
          await release.opened;
          await storage.put(...args);
        },
      },
    });
    await Promise.race([arrived.opened, done]);
    running.push({ release: release.open, done });
  }
  // Ninguna ha terminado todavía y aun así la sexta no entra.
  await assert.rejects(upload(c), /Máximo 5/);
  for (const { release, done } of running) {
    release();
    await done;
  }
  const where = { refundRequestId: c.refund.id, status: "AVAILABLE" as const };
  assert.equal(await prisma.evidenceFile.count({ where }), 5);
  await assert.rejects(upload(c), /Máximo 5/);
});

test("máximo 5 archivos con cargas realmente simultáneas", async (t) => {
  if (await singleSessionDatabase()) return t.skip("requiere un PostgreSQL real");
  const c = await makeCase();
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => upload(c)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 5);
  assert.equal(await prisma.evidenceFile.count({ where: { refundRequestId: c.refund.id } }), 5);
});

test("máximo 25MB acumulados por caso", async () => {
  const c = await makeCase();
  const nine = samplePdf("", 9 * 1024 * 1024);
  await upload(c, { bytes: nine });
  await upload(c, { bytes: nine });
  await assert.rejects(upload(c, { bytes: nine }), /25MB/);
  await upload(c, { bytes: samplePdf("", 7 * 1024 * 1024) }); // 25MB exactos
  await assert.rejects(upload(c), /25MB/);
});

test("si el almacenamiento falla al guardar, no queda un archivo disponible", async () => {
  const c = await makeCase();
  const failing: EvidenceStorage = {
    ...storage,
    put: async () => {
      throw new Error("sin conexión");
    },
  };
  await assert.rejects(upload(c, { storage: failing }), status(503));
  assert.equal(await prisma.evidenceFile.count({ where: { refundRequestId: c.refund.id } }), 0);

  const unknown: EvidenceStorage = {
    ...failing,
    exists: async () => {
      throw new Error("sin conexión");
    },
  };
  await assert.rejects(upload(c, { storage: unknown }), status(503));
  const [left] = await prisma.evidenceFile.findMany({ where: { refundRequestId: c.refund.id } });
  assert.equal(left.status, "DELETING");
  await assert.rejects(openEvidenceForDownload(asAdmin(c), left.id, storage), status(404));
});

// ---------- Acceso ----------

test("descargan el agente dueño y un administrador; el acceso admin queda registrado", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  const own = await openEvidenceForDownload(asOwner(c), id, storage);
  assert.equal(own.mimeType, "application/pdf");
  const accessLogs = () =>
    prisma.auditLog.findMany({ where: { action: "EVIDENCE_ACCESSED", entityId: c.refund.id } });
  assert.equal((await accessLogs()).length, 0);
  await openEvidenceForDownload(asAdmin(c), id, storage);
  const [log] = await accessLogs();
  assert.equal(log.userId, c.admin.id);
});

test("otro agente y el comprador no pueden descargar la evidencia", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  const other = await makeAgent();
  const outsiders = [
    { id: other.user.id, role: "AGENT" as const, agentProfileId: other.profile.id },
    { id: c.buyer.id, role: "BUYER" as const, agentProfileId: null },
    { id: c.buyer.id, role: "BUYER" as const, agentProfileId: c.agent.profile.id },
    { id: other.user.id, role: "AGENT" as const, agentProfileId: null },
  ];
  for (const viewer of outsiders) {
    await assert.rejects(openEvidenceForDownload(viewer, id, storage), status(404));
  }
  await assert.rejects(openEvidenceForDownload(asAdmin(c), "no-existe", storage), status(404));
});

test("las listas nunca exponen la clave de almacenamiento", async () => {
  const c = await makeCase();
  await upload(c);
  const [mine] = await listEvidenceForAgent(c.agent.profile.id, c.purchase.id);
  assert.equal(mine.evidenceFiles.length, 1);
  assert.ok(!("storageKey" in mine.evidenceFiles[0]));
  const admin = (await listRefundRequests()).find((r) => r.id === c.refund.id)!;
  assert.ok(!("storageKey" in admin.evidenceFiles[0]));
  const other = await makeAgent();
  assert.deepEqual(await listEvidenceForAgent(other.profile.id, c.purchase.id), []);
});

test("un archivo alterado en el almacenamiento no se entrega", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  const altered: EvidenceStorage = { ...storage, get: async () => Buffer.from("otra cosa") };
  await assert.rejects(openEvidenceForDownload(asOwner(c), id, altered), status(409));
});

// ---------- Eliminación ----------

test("no se elimina mientras la solicitud está pendiente", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  await assert.rejects(remove(c, id), status(409));
  assert.equal((await row(id)).status, "AVAILABLE");
});

test("no se elimina con una apelación pendiente", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  await resolveCase(c);
  await assert.rejects(
    deleteEvidence(
      { adminUserId: c.admin.id, evidenceId: id, reason: "x", confirmed: true },
      storage,
      async () => 1,
    ),
    /apelación pendiente/,
  );
  assert.equal((await row(id)).status, "AVAILABLE");
});

test("exige confirmación, motivo y un administrador activo", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  await resolveCase(c);
  const base = { adminUserId: c.admin.id, evidenceId: id, reason: "Revisado", confirmed: true };
  await assert.rejects(deleteEvidence({ ...base, confirmed: false }, storage), /Confirma/);
  await assert.rejects(deleteEvidence({ ...base, reason: "   " }, storage), /motivo/);
  await assert.rejects(deleteEvidence({ ...base, reason: "a".repeat(501) }, storage), /motivo/);
  await assert.rejects(
    deleteEvidence({ ...base, adminUserId: c.agent.user.id }, storage),
    status(403),
  );
  assert.equal((await row(id)).status, "AVAILABLE");
});

test("al eliminar borra el archivo y conserva metadatos, caso y auditoría", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  await resolveCase(c);
  const before = await row(id);
  const requestBefore = await prisma.refundRequest.findUniqueOrThrow({ where: { id: c.refund.id } });

  await remove(c, id);

  const after = await row(id);
  assert.equal(after.status, "DELETED");
  assert.equal(after.storageKey, null);
  assert.equal(await storage.exists(before.storageKey!), false);
  for (const key of ["originalName", "mimeType", "sizeBytes", "sha256", "uploadedByUserId"] as const) {
    assert.equal(after[key], before[key], key);
  }
  assert.deepEqual(after.createdAt, before.createdAt);
  assert.equal(after.deletedByUserId, c.admin.id);
  assert.equal(after.deletionReason, "Revisión terminada");
  assert.ok(after.deletedAt);
  assert.deepEqual(
    await prisma.refundRequest.findUniqueOrThrow({ where: { id: c.refund.id } }),
    requestBefore,
  );
  const actions = (await prisma.auditLog.findMany({ where: { entityId: c.refund.id } })).map(
    (l) => l.action,
  );
  assert.ok(actions.includes("EVIDENCE_DELETION_REQUESTED"));
  assert.ok(actions.includes("EVIDENCE_DELETED"));
  await assert.rejects(openEvidenceForDownload(asAdmin(c), id, storage), status(404));
  await assert.rejects(openEvidenceForDownload(asOwner(c), id, storage), status(404));
  // Repetir no cambia nada.
  await remove(c, id);
  assert.deepEqual((await row(id)).deletedAt, after.deletedAt);
});

for (const [label, broken] of [
  ["el proveedor lanza un error", { delete: async () => { throw new Error("caído"); } }],
  ["el archivo sigue existiendo", { delete: async () => {} }],
  ["no se puede comprobar", { exists: async () => { throw new Error("caído"); } }],
] as const) {
  test(`si ${label}, queda bloqueado en DELETING y se puede reintentar`, async () => {
    const c = await makeCase();
    const { id } = await upload(c);
    await resolveCase(c);
    await assert.rejects(remove(c, id, { ...storage, ...broken }), status(503));

    const stuck = await row(id);
    assert.equal(stuck.status, "DELETING");
    assert.ok(stuck.storageKey, "se conserva la referencia para reintentar");
    assert.ok(stuck.lastDeletionError);
    assert.equal(stuck.deletedAt, null);
    await assert.rejects(openEvidenceForDownload(asAdmin(c), id, storage), status(404));
    await assert.rejects(openEvidenceForDownload(asOwner(c), id, storage), status(404));

    await remove(c, id);
    assert.equal((await row(id)).status, "DELETED");
  });
}

test("la descarga se bloquea antes de pedir el borrado al proveedor", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  await resolveCase(c);
  let seen: string | undefined;
  await remove(c, id, {
    ...storage,
    delete: async (key) => {
      seen = (await row(id)).status;
      await storage.delete(key);
    },
  });
  assert.equal(seen, "DELETING");
});

test("dos eliminaciones superpuestas dejan un solo registro de borrado", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  await resolveCase(c);
  const arrived = gate();
  const release = gate();
  const first = remove(c, id, {
    ...storage,
    delete: async (key) => {
      arrived.open();
      await release.opened;
      await storage.delete(key);
    },
  });
  await Promise.race([arrived.opened, first]);
  await remove(c, id); // la segunda termina mientras la primera sigue en curso
  release.open();
  await first;
  assert.equal((await row(id)).status, "DELETED");
  assert.equal(
    await prisma.auditLog.count({ where: { action: "EVIDENCE_DELETED", entityId: c.refund.id } }),
    1,
  );
});
