import { createHash, randomUUID } from "crypto";
import { prisma, type Db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { logAudit } from "@/lib/services/audit";
import { countPendingAppeals } from "@/lib/services/appealsGuard";
import { validateAndProcessFile, FileValidationError } from "@/lib/fileValidation";
import {
  EVIDENCE_MAX_FILE_BYTES,
  EVIDENCE_MAX_FILES,
  EVIDENCE_MAX_TOTAL_BYTES,
  EVIDENCE_TYPES,
  EXTENSIONS,
} from "@/lib/fileRules";
import type { EvidenceStorage } from "@/lib/storage";
import type { UserRole } from "@/generated/prisma/enums";

export class EvidenceError extends Error {
  constructor(
    message: string,
    public status: 400 | 403 | 404 | 409 | 503 = 400,
  ) {
    super(message);
  }
}

const MAX_DELETION_REASON = 500;
// Plazo para guardar y publicar una carga. Mientras dura, ocupa cupo; pasado
// el plazo ya no puede publicarse.
export const UPLOAD_RESERVATION_MS = 15 * 60 * 1000;
// A partir de aquí una carga sin terminar se da por abandonada y un
// administrador puede eliminarla. Es muy superior a lo que dura una petición.
export const UPLOAD_ABANDONED_MS = 60 * 60 * 1000;
const ENTITY = "RefundRequest";

// Lo que ve un administrador: nunca la clave de almacenamiento.
export const ADMIN_EVIDENCE_SELECT = {
  id: true,
  status: true,
  scanStatus: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  sha256: true,
  createdAt: true,
  deletedAt: true,
  deletionReason: true,
  lastDeletionError: true,
  uploadedBy: { select: { name: true } },
  deletedBy: { select: { name: true } },
} as const;

// Lo que ve el agente: sin motivos internos ni quién eliminó.
const AGENT_EVIDENCE_SELECT = {
  id: true,
  status: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  createdAt: true,
  deletedAt: true,
  uploadedBy: { select: { name: true } },
} as const;

type QuotaFile = { status: string; createdAt: Date };

// Una fila ocupa cupo mientras su archivo exista o pueda llegar a publicarse.
export function occupiesQuota(file: QuotaFile, now = Date.now()): boolean {
  if (file.status === "UPLOADING") return now - file.createdAt.getTime() < UPLOAD_RESERVATION_MS;
  return file.status !== "DELETED";
}

export function isUploadInProgress(file: QuotaFile, now = Date.now()): boolean {
  return file.status === "UPLOADING" && now - file.createdAt.getTime() < UPLOAD_ABANDONED_MS;
}

// El caso es la compra del lead, con todas sus solicitudes (y apelaciones).
// Todo cambio de estado de sus archivos se hace bajo el bloqueo de esa fila,
// el mismo que toman requestRefund, approveRefund y rejectRefund: así cargar,
// publicar, decidir y eliminar nunca se cruzan.
function withCaseLock<T>(
  leadPurchaseId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LeadPurchase" WHERE id = ${leadPurchaseId} FOR UPDATE`;
      return fn(tx);
    },
    // Margen para esperar turno cuando hay varias cargas a la vez.
    { maxWait: 5_000, timeout: 15_000 },
  );
}

// ---------- Carga ----------

export async function uploadEvidence(
  params: {
    agentUserId: string;
    agentProfileId: string;
    refundRequestId: string;
    fileName: string;
    declaredType: string;
    bytes: Uint8Array;
  },
  storage: EvidenceStorage,
) {
  // Autorización antes de gastar trabajo en el archivo; se repite bajo el
  // bloqueo al reservar y otra vez al publicar.
  const { leadPurchaseId } = await assertCanUpload(
    prisma,
    params.refundRequestId,
    params.agentProfileId,
  );

  let file;
  try {
    file = await validateAndProcessFile(
      { bytes: params.bytes, fileName: params.fileName, declaredType: params.declaredType },
      { allowed: EVIDENCE_TYPES, maxBytes: EVIDENCE_MAX_FILE_BYTES },
    );
  } catch (e) {
    if (e instanceof FileValidationError) throw new EvidenceError(e.message, 400);
    throw e;
  }

  const key = `evidence/${randomUUID()}.${EXTENSIONS[file.mimeType][0]}`;
  const quota = {
    refundRequestId: params.refundRequestId,
    leadPurchaseId,
    sizeBytes: file.data.byteLength,
  };

  // 1. Reserva del cupo.
  const row = await withCaseLock(leadPurchaseId, async (tx) => {
    await assertCanUpload(tx, params.refundRequestId, params.agentProfileId);
    await assertWithinLimits(tx, quota);
    return tx.evidenceFile.create({
      data: {
        refundRequestId: params.refundRequestId,
        uploadedByUserId: params.agentUserId,
        originalName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.data.byteLength,
        sha256: file.sha256,
        storageKey: key,
      },
    });
  });
  const upload = {
    id: row.id,
    key,
    refundRequestId: params.refundRequestId,
    agentUserId: params.agentUserId,
    leadPurchaseId,
  };

  // 2. Guardado, fuera de cualquier transacción.
  try {
    await storage.put(key, file.data, file.mimeType);
  } catch (e) {
    console.error("No se pudo guardar la evidencia", row.id, e);
    await discardUnpublishedUpload(upload, storage, "Falló el guardado.");
    throw new EvidenceError("No se pudo guardar el archivo. Intenta de nuevo.", 503);
  }

  // 3. Publicación: se vuelve a comprobar todo y se audita en la misma
  // transacción.
  try {
    await withCaseLock(leadPurchaseId, async (tx) => {
      const current = await tx.evidenceFile.findUnique({
        where: { id: row.id },
        select: { status: true, createdAt: true },
      });
      if (current?.status !== "UPLOADING") {
        throw new EvidenceError("El archivo ya no está disponible.", 409);
      }
      if (!occupiesQuota(current)) {
        throw new EvidenceError("La carga tardó demasiado y venció. Vuelve a intentarlo.", 409);
      }
      await assertCanUpload(tx, params.refundRequestId, params.agentProfileId);
      await assertWithinLimits(tx, { ...quota, excludeId: row.id });
      await tx.evidenceFile.update({
        where: { id: row.id },
        data: { status: "AVAILABLE", availableAt: new Date() },
      });
      await logAudit(
        {
          userId: params.agentUserId,
          action: "EVIDENCE_UPLOADED",
          entityType: ENTITY,
          entityId: params.refundRequestId,
          metadata: { evidenceId: row.id, sizeBytes: file.data.byteLength, sha256: file.sha256 },
        },
        tx,
      );
    });
  } catch (e) {
    const expected = e instanceof EvidenceError;
    if (!expected) console.error("No se pudo publicar la evidencia", row.id, e);
    await discardUnpublishedUpload(
      upload,
      storage,
      expected ? e.message : "Falló la publicación.",
    );
    if (expected) throw e;
    throw new EvidenceError("No se pudo publicar el archivo. Intenta de nuevo.", 503);
  }
  return { id: row.id };
}

async function assertCanUpload(db: Db, refundRequestId: string, agentProfileId: string) {
  const request = await db.refundRequest.findFirst({
    where: { id: refundRequestId, leadPurchase: { agentId: agentProfileId } },
    select: { status: true, leadPurchaseId: true },
  });
  if (!request) throw new EvidenceError("Solicitud no encontrada.", 404);
  if (request.status !== "PENDING") {
    throw new EvidenceError("Solo puedes adjuntar archivos a una solicitud pendiente.", 409);
  }
  return request;
}

// Cantidad por solicitud; tamaño por caso completo.
async function assertWithinLimits(
  db: Db,
  params: {
    refundRequestId: string;
    leadPurchaseId: string;
    sizeBytes: number;
    excludeId?: string;
  },
) {
  const files = await db.evidenceFile.findMany({
    where: {
      refundRequest: { leadPurchaseId: params.leadPurchaseId },
      status: { not: "DELETED" },
      ...(params.excludeId ? { id: { not: params.excludeId } } : {}),
    },
    select: { refundRequestId: true, status: true, createdAt: true, sizeBytes: true },
  });
  const occupying = files.filter((f) => occupiesQuota(f));
  const inRequest = occupying.filter((f) => f.refundRequestId === params.refundRequestId);
  if (inRequest.length >= EVIDENCE_MAX_FILES) {
    throw new EvidenceError(`Máximo ${EVIDENCE_MAX_FILES} archivos por solicitud.`, 409);
  }
  const total = occupying.reduce((sum, f) => sum + f.sizeBytes, params.sizeBytes);
  if (total > EVIDENCE_MAX_TOTAL_BYTES) {
    throw new EvidenceError("Los archivos de este caso no pueden superar 25MB en total.", 409);
  }
}

// La carga no se publicó. Primero se bloquea la fila y después se borra el
// archivo: si no consta que se borró, queda en DELETING con su referencia.
// Nunca queda como DELETED una fila cuyo archivo pueda existir.
async function discardUnpublishedUpload(
  upload: {
    id: string;
    key: string;
    refundRequestId: string;
    agentUserId: string;
    leadPurchaseId: string;
  },
  storage: EvidenceStorage,
  reason: string,
) {
  const { id, key } = upload;
  try {
    const claim = await withCaseLock(upload.leadPurchaseId, (tx) =>
      tx.evidenceFile.updateMany({
        where: { id, status: "UPLOADING" },
        data: {
          status: "DELETING",
          deletionRequestedAt: new Date(),
          deletionReason: "Carga no publicada",
        },
      }),
    );
    if (claim.count === 0) {
      const current = await prisma.evidenceFile.findUnique({
        where: { id },
        select: { status: true },
      });
      // La publicación pudo aplicarse aunque llegara un error.
      if (current?.status === "AVAILABLE") return;
    }

    let removed = false;
    try {
      await storage.delete(key);
      removed = !(await storage.exists(key));
    } catch (e) {
      console.error("No se pudo borrar una carga no publicada", id, e);
    }

    if (!removed) {
      // Incluye una fila que un administrador ya hubiera dado por eliminada
      // mientras la carga seguía viva: se reabre.
      await withCaseLock(upload.leadPurchaseId, (tx) =>
        tx.evidenceFile.updateMany({
          where: { id, status: { not: "AVAILABLE" } },
          data: {
            status: "DELETING",
            storageKey: key,
            deletedAt: null,
            deletedByUserId: null,
            lastDeletionError: "No se pudo comprobar que el archivo no quedó guardado.",
          },
        }),
      );
    } else if (claim.count === 1) {
      // Nunca fue evidencia. No se borra si entretanto un administrador pidió
      // eliminarla: su registro se conserva.
      await withCaseLock(upload.leadPurchaseId, (tx) =>
        tx.evidenceFile.deleteMany({
          where: { id, status: "DELETING", deletionRequestedByUserId: null },
        }),
      );
    }
    await logAudit({
      userId: upload.agentUserId,
      action: "EVIDENCE_UPLOAD_REJECTED",
      entityType: ENTITY,
      entityId: upload.refundRequestId,
      metadata: { evidenceId: id, reason, fileRemoved: removed },
    });
  } catch (e) {
    console.error("No se pudo cerrar una carga no publicada", id, e);
  }
}

// ---------- Lectura ----------

export async function listEvidenceForAgent(agentProfileId: string, leadPurchaseId: string) {
  return prisma.refundRequest.findMany({
    where: { leadPurchaseId, leadPurchase: { agentId: agentProfileId } },
    orderBy: { requestedAt: "desc" },
    select: {
      id: true,
      category: true,
      status: true,
      requestedAt: true,
      // La respuesta de administración: el agente debe poder entender la decisión.
      decidedAt: true,
      decisionReason: true,
      evidenceFiles: { orderBy: { createdAt: "asc" }, select: AGENT_EVIDENCE_SELECT },
    },
  });
}

export async function openEvidenceForDownload(
  viewer: { id: string; role: UserRole; agentProfileId: string | null },
  evidenceId: string,
  storage: EvidenceStorage,
) {
  // Lo ajeno y lo inexistente responden igual: no se revela qué existe.
  const notFound = () => new EvidenceError("Archivo no disponible.", 404);

  const file = await prisma.evidenceFile.findUnique({
    where: { id: evidenceId },
    include: { refundRequest: { select: { leadPurchase: { select: { agentId: true } } } } },
  });
  if (!file) throw notFound();
  const isOwner =
    viewer.role === "AGENT" &&
    viewer.agentProfileId !== null &&
    file.refundRequest.leadPurchase.agentId === viewer.agentProfileId;
  if (viewer.role !== "ADMIN" && !isOwner) throw notFound();
  if (file.status !== "AVAILABLE" || !file.storageKey) throw notFound();

  let data: Buffer | null;
  try {
    data = await storage.get(file.storageKey);
  } catch (e) {
    console.error("No se pudo leer la evidencia", file.id, e);
    throw new EvidenceError("No se pudo leer el archivo. Intenta de nuevo.", 503);
  }
  if (!data) throw notFound();
  if (createHash("sha256").update(data).digest("hex") !== file.sha256) {
    console.error("La evidencia no coincide con su huella registrada", file.id);
    throw new EvidenceError("El archivo no supera la comprobación de integridad.", 409);
  }

  // Pudo pedirse su eliminación mientras se leía.
  const stillAvailable = await prisma.evidenceFile.count({
    where: { id: file.id, status: "AVAILABLE" },
  });
  if (!stillAvailable) throw notFound();

  // Si el acceso administrativo no puede registrarse, no se entrega.
  if (viewer.role === "ADMIN") {
    await logAudit({
      userId: viewer.id,
      action: "EVIDENCE_ACCESSED",
      entityType: ENTITY,
      entityId: file.refundRequestId,
      metadata: { evidenceId: file.id },
    });
  }

  return { data, fileName: file.originalName, mimeType: file.mimeType };
}

// ---------- Eliminación ----------

export async function getDeletionBlocker(
  db: Db,
  refundRequest: { status: string; leadPurchaseId: string },
  countAppeals: typeof countPendingAppeals = countPendingAppeals,
): Promise<string | null> {
  if (refundRequest.status === "PENDING") {
    return "La solicitud todavía no está resuelta.";
  }
  const pendingRequests = await db.refundRequest.count({
    where: { leadPurchaseId: refundRequest.leadPurchaseId, status: "PENDING" },
  });
  if (pendingRequests > 0) return "Hay otra solicitud pendiente sobre este lead.";
  if ((await countAppeals(db, refundRequest.leadPurchaseId)) > 0) {
    return "Hay una apelación pendiente sobre este caso.";
  }
  return null;
}

export async function deleteEvidence(
  params: { adminUserId: string; evidenceId: string; reason: string; confirmed: boolean },
  storage: EvidenceStorage,
  countAppeals: typeof countPendingAppeals = countPendingAppeals,
) {
  const reason = params.reason.trim();
  if (!params.confirmed) {
    throw new EvidenceError("Confirma que quieres eliminar el archivo de forma permanente.");
  }
  if (!reason || reason.length > MAX_DELETION_REASON) {
    throw new EvidenceError(`Indica un motivo (máximo ${MAX_DELETION_REASON} caracteres).`);
  }
  const admin = await prisma.user.findUnique({
    where: { id: params.adminUserId },
    select: { role: true, active: true },
  });
  if (!admin || admin.role !== "ADMIN" || !admin.active) {
    throw new EvidenceError("Solo un administrador puede eliminar evidencias.", 403);
  }

  // Paso 1: bloquear el acceso y dejar constancia, antes de tocar el archivo.
  const found = await prisma.evidenceFile.findUnique({
    where: { id: params.evidenceId },
    select: { refundRequest: { select: { leadPurchaseId: true } } },
  });
  if (!found) throw new EvidenceError("Archivo no encontrado.", 404);
  const { leadPurchaseId } = found.refundRequest;

  const target = await withCaseLock(leadPurchaseId, async (tx) => {
    const file = await tx.evidenceFile.findUnique({
      where: { id: params.evidenceId },
      include: { refundRequest: { select: { status: true, leadPurchaseId: true } } },
    });
    if (!file) throw new EvidenceError("Archivo no encontrado.", 404);
    if (file.status === "DELETED") return null;
    // Borrar mientras se está guardando podría dar por eliminado un archivo
    // que aparece después.
    if (isUploadInProgress(file)) {
      throw new EvidenceError(
        "La carga todavía está en curso. Espera a que termine para eliminarla.",
        409,
      );
    }

    const blocker = await getDeletionBlocker(tx, file.refundRequest, countAppeals);
    if (blocker) throw new EvidenceError(blocker, 409);

    await tx.evidenceFile.update({
      where: { id: file.id },
      data: {
        status: "DELETING",
        deletionRequestedAt: file.deletionRequestedAt ?? new Date(),
        deletionRequestedByUserId: params.adminUserId,
        deletionReason: reason,
      },
    });
    await logAudit(
      {
        userId: params.adminUserId,
        action: "EVIDENCE_DELETION_REQUESTED",
        entityType: ENTITY,
        entityId: file.refundRequestId,
        metadata: { evidenceId: file.id, reason },
      },
      tx,
    );
    return file;
  });
  if (!target) return { status: "DELETED" as const };

  // Paso 2: borrar y comprobar. Paso 3: solo bajo el bloqueo, y tras comprobar
  // otra vez que no existe, se declara eliminado. Ante cualquier duda queda en
  // DELETING.
  try {
    const key = target.storageKey;
    const assertGone = async () => {
      if (key && (await storage.exists(key))) {
        throw new Error("El archivo sigue existiendo tras pedir su eliminación.");
      }
    };
    if (key) await storage.delete(key);
    await assertGone();
    await withCaseLock(leadPurchaseId, async (tx) => {
      const pending = await tx.evidenceFile.count({
        where: { id: target.id, status: "DELETING" },
      });
      if (!pending) return; // otro reintento simultáneo ya lo cerró
      await assertGone();
      await tx.evidenceFile.update({
        where: { id: target.id },
        data: {
          status: "DELETED",
          storageKey: null,
          lastDeletionError: null,
          deletedAt: new Date(),
          deletedByUserId: params.adminUserId,
        },
      });
      await logAudit(
        {
          userId: params.adminUserId,
          action: "EVIDENCE_DELETED",
          entityType: ENTITY,
          entityId: target.refundRequestId,
          metadata: { evidenceId: target.id },
        },
        tx,
      );
    });
  } catch (e) {
    console.error("No se pudo eliminar la evidencia", target.id, e);
    await prisma.evidenceFile.updateMany({
      where: { id: target.id, status: "DELETING" },
      data: { lastDeletionError: "No se pudo confirmar la eliminación." },
    });
    await logAudit({
      userId: params.adminUserId,
      action: "EVIDENCE_DELETION_FAILED",
      entityType: ENTITY,
      entityId: target.refundRequestId,
      metadata: { evidenceId: target.id },
    });
    throw new EvidenceError(
      "No se pudo confirmar la eliminación. El archivo sigue bloqueado; puedes reintentar.",
      503,
    );
  }
  return { status: "DELETED" as const };
}
