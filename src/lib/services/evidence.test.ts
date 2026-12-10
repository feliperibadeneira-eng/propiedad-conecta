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
import type { EvidenceStorage } from "../storage";
import { gate, singleSessionDatabase } from "../testHelpers";
import { EVIDENCE_MAX_FILE_BYTES } from "../fileRules";
import { sampleImage, samplePdf } from "../testFiles";
import { createRequest } from "./requests";
import {
  approveRefund,
  completeRefundAudit,
  purchaseWithCredits,
  rejectRefund,
  requestRefund,
  updateRefundAuditChecklist,
} from "./purchase";
import {
  deleteEvidence,
  EvidenceError,
  listEvidenceForAgent,
  openEvidenceForDownload,
  uploadEvidence,
  UPLOAD_ABANDONED_MS,
  UPLOAD_RESERVATION_MS,
} from "./evidence";
import { listRefundRequests } from "./admin";
import { getPurchasedLeadsForAgent } from "./leads";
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

test("el agente ve la respuesta de administración a su devolución, y nadie más", async () => {
  const c = await makeCase();

  // Pendiente: todavía no hay decisión que mostrar.
  const [pending] = await listEvidenceForAgent(c.agent.profile.id, c.purchase.id);
  assert.equal(pending.status, "PENDING");
  assert.equal(pending.decisionReason, null);
  assert.equal(pending.decidedAt, null);

  await resolveCase(c); // aprueba con el motivo «Verificado»
  const [approved] = await listEvidenceForAgent(c.agent.profile.id, c.purchase.id);
  assert.equal(approved.status, "APPROVED");
  assert.equal(approved.decisionReason, "Verificado");
  assert.ok(approved.decidedAt instanceof Date);

  // La tarjeta de «Mis leads» también la recibe (la última devolución del lead).
  const mine = (await getPurchasedLeadsForAgent(c.agent.profile.id)).find((p) => p.id === c.purchase.id)!;
  assert.equal(mine.refundRequests.length, 1);
  assert.equal(mine.refundRequests[0].decisionReason, "Verificado");

  // Otro agente no ve nada de este caso.
  const other = await makeAgent();
  assert.deepEqual(await listEvidenceForAgent(other.profile.id, c.purchase.id), []);
  assert.deepEqual(await getPurchasedLeadsForAgent(other.profile.id), []);
});

test("un rechazo también muestra su motivo al agente", async () => {
  const c = await makeCase();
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
  await rejectRefund({
    adminUserId: c.admin.id,
    refundRequestId: c.refund.id,
    decisionReason: "El comprador sí respondió el mismo día.",
  });
  const [rejected] = await listEvidenceForAgent(c.agent.profile.id, c.purchase.id);
  assert.equal(rejected.status, "REJECTED");
  assert.equal(rejected.decisionReason, "El comprador sí respondió el mismo día.");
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

// ---------- Privacidad interna ----------

test("el agente no recibe el motivo de eliminación ni quién eliminó", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  await resolveCase(c);
  await remove(c, id);
  const [mine] = await listEvidenceForAgent(c.agent.profile.id, c.purchase.id);
  const file = mine.evidenceFiles[0] as Record<string, unknown>;
  assert.equal(file.status, "DELETED");
  for (const key of ["deletionReason", "deletedBy", "deletedByUserId", "lastDeletionError", "storageKey"]) {
    assert.ok(!(key in file), key);
  }
  assert.ok(!JSON.stringify(mine).includes("Revisión terminada"));
  // El historial administrativo lo conserva.
  const history = (await listRefundRequests()).find((r) => r.id === c.refund.id)!;
  assert.equal(history.evidenceFiles[0].deletionReason, "Revisión terminada");
  assert.equal(history.evidenceFiles[0].deletedBy?.name, c.admin.name);
});

// ---------- Límite por caso ----------

async function secondRequest(c: Case): Promise<Case> {
  await updateAndReject(c);
  const refund = await requestRefund({
    agentProfileId: c.agent.profile.id,
    agentUserId: c.agent.user.id,
    leadPurchaseId: c.purchase.id,
    category: "PLATFORM_ERROR",
    reason: "Segundo intento",
  });
  return { ...c, refund };
}

async function completeAudit(c: Case) {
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
}
const reject = (c: Case) =>
  rejectRefund({ adminUserId: c.admin.id, refundRequestId: c.refund.id, decisionReason: "No procede" });
async function updateAndReject(c: Case) {
  await completeAudit(c);
  await reject(c);
}

const pdfOf = (megabytes: number) => samplePdf("", megabytes * 1024 * 1024);

test("los 25MB suman todas las solicitudes del mismo lead", async () => {
  const first = await makeCase();
  await upload(first, { bytes: pdfOf(9) });
  await upload(first, { bytes: pdfOf(9) });
  const second = await secondRequest(first);
  await assert.rejects(upload(second, { bytes: pdfOf(8) }), /25MB/);
  await upload(second, { bytes: pdfOf(7) }); // 25MB exactos
  await assert.rejects(upload(second), /25MB/);
});

test("el límite de 5 archivos es por solicitud, y lo eliminado libera tamaño", async () => {
  const first = await makeCase();
  for (let i = 0; i < 5; i++) await upload(first);
  await assert.rejects(upload(first), /Máximo 5/);
  const second = await secondRequest(first);
  for (let i = 0; i < 5; i++) await upload(second);
  await assert.rejects(upload(second), /Máximo 5/);

  const other = await makeCase();
  const a = await upload(other, { bytes: pdfOf(10) });
  await upload(other, { bytes: pdfOf(10) });
  const next = await secondRequest(other);
  await assert.rejects(upload(next, { bytes: pdfOf(10) }), /25MB/);
  // Eliminar exige que no haya otra solicitud pendiente.
  await assert.rejects(remove(other, a.id), /pendiente/);
  await updateAndReject(next);
  await remove(other, a.id);
  assert.equal((await row(a.id)).status, "DELETED");
});

// ---------- Cargas en curso, decisión y vencimiento ----------

// Inicia una carga y la deja detenida justo antes de guardar.
async function pausedUpload(
  c: Case,
  opts: { storage?: EvidenceStorage; bytes?: Uint8Array } = {},
) {
  const base = opts.storage ?? storage;
  const arrived = gate();
  const release = gate();
  let key = "";
  const done = upload(c, {
    bytes: opts.bytes,
    storage: {
      ...base,
      put: async (k, data, type) => {
        key = k;
        arrived.open();
        await release.opened;
        await base.put(k, data, type);
      },
    },
  });
  done.catch(() => {});
  await Promise.race([arrived.opened, done]);
  const { id } = await prisma.evidenceFile.findUniqueOrThrow({ where: { storageKey: key } });
  return { id, key, done, release: release.open };
}

const age = (id: string, ms: number) =>
  prisma.evidenceFile.update({ where: { id }, data: { createdAt: new Date(Date.now() - ms) } });
const rowsOf = (c: Case) =>
  prisma.evidenceFile.findMany({ where: { refundRequestId: c.refund.id } });
const auditOf = (c: Case, action: string) =>
  prisma.auditLog.findMany({ where: { action, entityId: c.refund.id } });
const brokenDelete: Partial<EvidenceStorage> = {
  delete: async () => {
    throw new Error("proveedor caído");
  },
};

test("no se puede eliminar una carga en curso", async () => {
  const c = await makeCase();
  const p = await pausedUpload(c);
  await resolveCase(c);
  for (const elapsed of [0, UPLOAD_RESERVATION_MS + 1000, UPLOAD_ABANDONED_MS - 5000]) {
    await age(p.id, elapsed);
    await assert.rejects(remove(c, p.id), /todavía está en curso/);
    assert.equal((await row(p.id)).status, "UPLOADING");
  }
  p.release();
  await assert.rejects(p.done, status(409));
  assert.equal(await storage.exists(p.key), false);
});

test("una carga abandonada se elimina y, si termina después, no deja archivo", async () => {
  const c = await makeCase();
  const p = await pausedUpload(c);
  await resolveCase(c);
  await age(p.id, UPLOAD_ABANDONED_MS + 1000);
  await remove(c, p.id);
  assert.equal((await row(p.id)).status, "DELETED");

  p.release();
  await assert.rejects(p.done, status(409));
  assert.equal(await storage.exists(p.key), false);
  const after = await row(p.id);
  assert.equal(after.status, "DELETED", "se conserva el registro del borrado");
  assert.equal(after.deletedByUserId, c.admin.id);
});

test("si ese archivo tardío no puede borrarse, deja de figurar como eliminado", async () => {
  const c = await makeCase();
  let broken = false;
  const flaky: EvidenceStorage = {
    ...storage,
    delete: async (key) => {
      if (broken) throw new Error("proveedor caído");
      await storage.delete(key);
    },
  };
  const p = await pausedUpload(c, { storage: flaky });
  await resolveCase(c);
  await age(p.id, UPLOAD_ABANDONED_MS + 1000);
  await remove(c, p.id, flaky);
  broken = true;
  p.release();
  await assert.rejects(p.done, status(409));

  assert.equal(await storage.exists(p.key), true);
  const stuck = await row(p.id);
  assert.equal(stuck.status, "DELETING");
  assert.equal(stuck.storageKey, p.key);
  assert.equal(stuck.deletedAt, null);
  assert.ok(stuck.lastDeletionError);
  await assert.rejects(openEvidenceForDownload(asAdmin(c), p.id, storage), status(404));

  await remove(c, p.id);
  assert.equal((await row(p.id)).status, "DELETED");
  assert.equal(await storage.exists(p.key), false);
});

for (const decision of ["aprobada", "rechazada"] as const) {
  test(`no se publica si la solicitud fue ${decision} durante la carga`, async () => {
    const c = await makeCase();
    const p = await pausedUpload(c);
    if (decision === "aprobada") await resolveCase(c);
    else await updateAndReject(c);
    p.release();
    await assert.rejects(p.done, /solicitud pendiente/);

    assert.deepEqual(await rowsOf(c), []);
    assert.equal(await storage.exists(p.key), false);
    assert.equal((await auditOf(c, "EVIDENCE_UPLOADED")).length, 0);
    const [log] = await auditOf(c, "EVIDENCE_UPLOAD_REJECTED");
    assert.equal((log.metadata as { fileRemoved: boolean }).fileRemoved, true);
  });
}

test("rechazada por decisión y sin poder borrar: queda bloqueada y rastreable", async () => {
  const c = await makeCase();
  const p = await pausedUpload(c, { storage: { ...storage, ...brokenDelete } });
  await resolveCase(c);
  p.release();
  await assert.rejects(p.done, status(409));
  const stuck = await row(p.id);
  assert.equal(stuck.status, "DELETING");
  assert.equal(stuck.storageKey, p.key);
  await assert.rejects(openEvidenceForDownload(asOwner(c), p.id, storage), status(404));
  await remove(c, p.id);
  assert.equal(await storage.exists(p.key), false);
});

test("una carga vencida no se publica ni permite superar los 5 archivos", async () => {
  const c = await makeCase();
  const p = await pausedUpload(c);
  await age(p.id, UPLOAD_RESERVATION_MS + 1000);
  for (let i = 0; i < 5; i++) await upload(c);
  p.release();
  await assert.rejects(p.done, /venció/);
  const files = await rowsOf(c);
  assert.equal(files.length, 5);
  assert.ok(files.every((f) => f.status === "AVAILABLE"));
  assert.equal(await storage.exists(p.key), false);
});

test("una carga vencida tampoco permite superar los 25MB", async () => {
  const c = await makeCase();
  const p = await pausedUpload(c, { bytes: pdfOf(9) });
  await age(p.id, UPLOAD_RESERVATION_MS + 1000);
  await upload(c, { bytes: pdfOf(10) });
  await upload(c, { bytes: pdfOf(10) });
  p.release();
  await assert.rejects(p.done, /venció/);
  const total = (await rowsOf(c)).reduce((sum, f) => sum + f.sizeBytes, 0);
  assert.equal(total, 20 * 1024 * 1024);
});

test("al publicar se vuelven a comprobar los límites", async () => {
  const c = await makeCase();
  const p = await pausedUpload(c);
  const template = await row(p.id);
  await prisma.evidenceFile.createMany({
    data: Array.from({ length: 5 }, (_, i) => ({
      refundRequestId: c.refund.id,
      uploadedByUserId: template.uploadedByUserId,
      status: "AVAILABLE" as const,
      originalName: `x${i}.pdf`,
      mimeType: "application/pdf",
      sizeBytes: 10,
      sha256: "0".repeat(64),
    })),
  });
  p.release();
  await assert.rejects(p.done, /Máximo 5/);
});

// ---------- Auditoría de la carga ----------

test("publicar y auditar son una sola operación", async () => {
  const c = await makeCase();
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION fallar_auditoria_prueba() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'auditoria no disponible'; END; $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(`
    CREATE TRIGGER fallar_auditoria_prueba BEFORE INSERT ON "AuditLog"
    FOR EACH ROW WHEN (NEW.action = 'EVIDENCE_UPLOADED') EXECUTE FUNCTION fallar_auditoria_prueba()`);
  let key = "";
  try {
    await assert.rejects(
      upload(c, {
        storage: {
          ...storage,
          put: async (k, data, type) => {
            key = k;
            await storage.put(k, data, type);
          },
        },
      }),
      status(503),
    );
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER fallar_auditoria_prueba ON "AuditLog"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION fallar_auditoria_prueba()`);
  }
  assert.deepEqual(await rowsOf(c), [], "sin auditoría no queda archivo publicado");
  assert.equal(await storage.exists(key), false);
  assert.equal((await auditOf(c, "EVIDENCE_UPLOAD_REJECTED")).length, 1);
});

// ---------- Concurrencia (PostgreSQL real) ----------

const ROUNDS = 10;

function realDbTest(name: string, fn: () => Promise<void>) {
  test(name, async (t) => {
    if (await singleSessionDatabase(prisma)) return t.skip("requiere un PostgreSQL real");
    await fn();
  });
}

const fulfilled = (results: PromiseSettledResult<unknown>[]) =>
  results.filter((r) => r.status === "fulfilled").length;
// Todo rechazo debe ser una negativa controlada, no un fallo de la base.
function assertCleanRejections(results: PromiseSettledResult<unknown>[], pattern: RegExp) {
  for (const r of results) {
    if (r.status === "rejected") assert.match(String(r.reason?.message), pattern);
  }
}
const publishedAndStored = async (c: Case) => {
  for (const file of await rowsOf(c)) {
    assert.equal(file.status, "AVAILABLE");
    assert.equal(await storage.exists(file.storageKey!), true);
  }
};

realDbTest("cargas simultáneas no superan cinco archivos", async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const c = await makeCase();
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => upload(c)));
    assert.equal(fulfilled(results), 5, `ronda ${round}`);
    assertCleanRejections(results, /Máximo 5/);
    assert.equal((await rowsOf(c)).length, 5);
    await publishedAndStored(c);
  }
});

realDbTest("cargas simultáneas no superan 25MB", async () => {
  const nine = pdfOf(9);
  for (let round = 0; round < 4; round++) {
    const c = await makeCase();
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => upload(c, { bytes: nine })),
    );
    assert.equal(fulfilled(results), 2, `ronda ${round}`);
    assertCleanRejections(results, /25MB/);
    await publishedAndStored(c);
  }
});

realDbTest("cargas simultáneas respetan los 25MB del caso completo", async () => {
  for (let round = 0; round < 3; round++) {
    const first = await makeCase();
    await upload(first, { bytes: pdfOf(8) });
    await upload(first, { bytes: pdfOf(8) });
    const second = await secondRequest(first);
    const five = pdfOf(5);
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => upload(second, { bytes: five })),
    );
    assert.equal(fulfilled(results), 1, `ronda ${round}`);
    assertCleanRejections(results, /25MB/);
  }
});

// Mantiene abierta una transacción que bloquea el caso y rechaza la solicitud,
// y comprueba que la publicación espera su resultado.
realDbTest("la publicación espera a una decisión en curso y la respeta", async () => {
  const c = await makeCase();
  const p = await pausedUpload(c);
  const locked = gate();
  const commit = gate();
  const decision = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LeadPurchase" WHERE id = ${c.purchase.id} FOR UPDATE`;
      await tx.refundRequest.update({ where: { id: c.refund.id }, data: { status: "REJECTED" } });
      locked.open();
      await commit.opened;
    },
    { timeout: 10_000 },
  );
  await locked.opened;
  let settled = false;
  const upload_ = p.done.finally(() => {
    settled = true;
  });
  upload_.catch(() => {});
  p.release();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(settled, false, "la publicación debe esperar el bloqueo");
  commit.open();
  await decision;
  await assert.rejects(upload_, /solicitud pendiente/);
  assert.deepEqual(await rowsOf(c), []);
});

realDbTest("carga y decisión simultáneas: nunca se publica después de decidir", async () => {
  const outcomes = { publicada: 0, rechazada: 0 };
  for (let round = 0; round < 30; round++) {
    const c = await makeCase();
    await completeAudit(c);
    // La decisión llega en distintos momentos de la carga.
    const [uploaded, decided] = await Promise.allSettled([
      upload(c),
      new Promise((r) => setTimeout(r, round * 2)).then(() => reject(c)),
    ]);
    assert.equal(decided.status, "fulfilled", `ronda ${round}`);
    const [decisionLog] = await auditOf(c, "REFUND_REJECTED");
    if (uploaded.status === "fulfilled") {
      outcomes.publicada++;
      const [uploadLog] = await auditOf(c, "EVIDENCE_UPLOADED");
      assert.ok(uploadLog.createdAt <= decisionLog.createdAt, `ronda ${round}`);
      await publishedAndStored(c);
    } else {
      outcomes.rechazada++;
      assert.match(String(uploaded.reason.message), /solicitud pendiente/);
      assert.deepEqual(await rowsOf(c), []);
    }
  }
  console.log("carga frente a decisión:", JSON.stringify(outcomes));
  assert.ok(outcomes.publicada > 0 && outcomes.rechazada > 0, "deben darse ambos órdenes");
});

realDbTest("eliminaciones simultáneas con una carga en curso no la dan por eliminada", async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const c = await makeCase();
    const p = await pausedUpload(c);
    await updateAndReject(c);
    p.release();
    const results = await Promise.allSettled([p.done, remove(c, p.id), remove(c, p.id)]);
    assert.equal(results[0].status, "rejected", "no se publica tras la decisión");
    assertCleanRejections(results, /pendiente|disponible|en curso|no encontrado/);
    // Haya llegado antes o después, nunca hay un DELETED con archivo.
    assert.equal(await storage.exists(p.key), false, `ronda ${round}`);
    for (const file of await rowsOf(c)) assert.notEqual(file.status, "AVAILABLE");
  }
});

realDbTest("eliminaciones simultáneas dejan un solo registro de borrado", async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const c = await makeCase();
    const { id } = await upload(c);
    await resolveCase(c);
    const results = await Promise.allSettled([remove(c, id), remove(c, id), remove(c, id)]);
    assert.equal(fulfilled(results), 3);
    assert.equal((await auditOf(c, "EVIDENCE_DELETED")).length, 1);
    const final = await row(id);
    assert.equal(final.status, "DELETED", `ronda ${round}`);
    assert.equal(final.storageKey, null);
  }
});

// Un reintento que termina tarde no puede devolver a DELETING lo ya eliminado.
realDbTest("reintentos escalonados nunca reabren un archivo eliminado", async () => {
  for (let round = 0; round < 20; round++) {
    const c = await makeCase();
    const { id } = await upload(c);
    await resolveCase(c);
    await Promise.all(
      [0, 1, 2, 3].map((n) =>
        new Promise((r) => setTimeout(r, n * (round % 5))).then(() => remove(c, id)),
      ),
    );
    assert.equal((await row(id)).status, "DELETED", `ronda ${round}`);
    assert.equal((await auditOf(c, "EVIDENCE_DELETED")).length, 1);
  }
});

// El archivo reaparece entre la comprobación y el cierre del borrado.
test("si el archivo reaparece antes de cerrar el borrado, no se declara eliminado", async () => {
  const c = await makeCase();
  const { id } = await upload(c);
  await resolveCase(c);
  let checks = 0;
  const reappears: EvidenceStorage = { ...storage, exists: async () => ++checks > 1 };
  await assert.rejects(remove(c, id, reappears), status(503));
  assert.equal(checks, 2);
  const stuck = await row(id);
  assert.equal(stuck.status, "DELETING");
  assert.ok(stuck.storageKey);
  assert.equal((await auditOf(c, "EVIDENCE_DELETED")).length, 0);
});
