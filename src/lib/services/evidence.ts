import { createHash, randomUUID } from "crypto";
import { prisma, type Db } from "@/lib/db";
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
// Una carga que lleve más que esto sin terminar se da por abandonada y deja de
// ocupar cupo (la fila queda y un administrador puede eliminarla).
const STALE_UPLOAD_MS = 60 * 60 * 1000;
const ENTITY = "RefundRequest";

// Lo que puede mostrarse en pantalla: nunca la clave de almacenamiento.
export const EVIDENCE_VIEW_SELECT = {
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

async function lockRefundRequest(db: Db, refundRequestId: string) {
  await db.$queryRaw`SELECT id FROM "RefundRequest" WHERE id = ${refundRequestId} FOR UPDATE`;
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
  // bloqueo más abajo.
  await assertCanUpload(prisma, params.refundRequestId, params.agentProfileId);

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

  // Reserva del cupo bajo bloqueo: dos cargas simultáneas no pueden superar
  // los límites.
  const row = await prisma.$transaction(async (tx) => {
    await lockRefundRequest(tx, params.refundRequestId);
    await assertCanUpload(tx, params.refundRequestId, params.agentProfileId);

    const occupying = await tx.evidenceFile.findMany({
      where: {
        refundRequestId: params.refundRequestId,
        OR: [
          { status: { in: ["AVAILABLE", "DELETING"] } },
          { status: "UPLOADING", createdAt: { gt: new Date(Date.now() - STALE_UPLOAD_MS) } },
        ],
      },
      select: { sizeBytes: true },
    });
    if (occupying.length >= EVIDENCE_MAX_FILES) {
      throw new EvidenceError(`Máximo ${EVIDENCE_MAX_FILES} archivos por solicitud.`, 409);
    }
    const total = occupying.reduce((sum, f) => sum + f.sizeBytes, 0) + file.data.byteLength;
    if (total > EVIDENCE_MAX_TOTAL_BYTES) {
      throw new EvidenceError("Los archivos de este caso no pueden superar 25MB en total.", 409);
    }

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

  try {
    await storage.put(key, file.data, file.mimeType);
  } catch (e) {
    console.error("No se pudo guardar la evidencia", row.id, e);
    await discardFailedUpload(row.id, key, storage);
    throw new EvidenceError("No se pudo guardar el archivo. Intenta de nuevo.", 503);
  }

  // Si mientras tanto un administrador pidió eliminarla, no se publica.
  const published = await prisma.evidenceFile.updateMany({
    where: { id: row.id, status: "UPLOADING" },
    data: { status: "AVAILABLE", availableAt: new Date() },
  });
  if (published.count === 0) {
    await storage.delete(key);
    throw new EvidenceError("El archivo ya no está disponible.", 409);
  }
  await logAudit({
    userId: params.agentUserId,
    action: "EVIDENCE_UPLOADED",
    entityType: ENTITY,
    entityId: params.refundRequestId,
    metadata: { evidenceId: row.id, sizeBytes: file.data.byteLength },
  });
  return { id: row.id };
}

async function assertCanUpload(db: Db, refundRequestId: string, agentProfileId: string) {
  const request = await db.refundRequest.findFirst({
    where: { id: refundRequestId, leadPurchase: { agentId: agentProfileId } },
    select: { status: true },
  });
  if (!request) throw new EvidenceError("Solicitud no encontrada.", 404);
  if (request.status !== "PENDING") {
    throw new EvidenceError("Solo puedes adjuntar archivos a una solicitud pendiente.", 409);
  }
}

// La carga falló: si consta que no quedó nada guardado, se descarta la fila;
// si no se puede comprobar, queda bloqueada en DELETING para reintentar.
async function discardFailedUpload(id: string, key: string, storage: EvidenceStorage) {
  try {
    await storage.delete(key);
    if (!(await storage.exists(key))) {
      await prisma.evidenceFile.deleteMany({ where: { id, status: "UPLOADING" } });
      return;
    }
  } catch (e) {
    console.error("No se pudo limpiar una carga fallida", id, e);
  }
  await prisma.evidenceFile.updateMany({
    where: { id, status: "UPLOADING" },
    data: {
      status: "DELETING",
      deletionRequestedAt: new Date(),
      deletionReason: "Carga fallida",
      lastDeletionError: "No se pudo comprobar que el archivo no quedó guardado.",
    },
  });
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
      evidenceFiles: { orderBy: { createdAt: "asc" }, select: EVIDENCE_VIEW_SELECT },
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
  const target = await prisma.$transaction(async (tx) => {
    const found = await tx.evidenceFile.findUnique({
      where: { id: params.evidenceId },
      select: { refundRequestId: true },
    });
    if (!found) throw new EvidenceError("Archivo no encontrado.", 404);
    await lockRefundRequest(tx, found.refundRequestId);
    const file = await tx.evidenceFile.findUniqueOrThrow({
      where: { id: params.evidenceId },
      include: { refundRequest: { select: { status: true, leadPurchaseId: true } } },
    });
    if (file.status === "DELETED") return null;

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

  // Paso 2: borrar y comprobar. Ante cualquier duda queda en DELETING.
  try {
    if (target.storageKey) {
      await storage.delete(target.storageKey);
      if (await storage.exists(target.storageKey)) {
        throw new Error("El archivo sigue existiendo tras pedir su eliminación.");
      }
    }
  } catch (e) {
    console.error("No se pudo eliminar la evidencia", target.id, e);
    await prisma.evidenceFile.updateMany({
      where: { id: target.id, status: "DELETING" },
      data: { lastDeletionError: "El proveedor de almacenamiento no confirmó la eliminación." },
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

  // Paso 3: solo ahora se declara eliminado.
  await prisma.$transaction(async (tx) => {
    const done = await tx.evidenceFile.updateMany({
      where: { id: target.id, status: "DELETING" },
      data: {
        status: "DELETED",
        storageKey: null,
        lastDeletionError: null,
        deletedAt: new Date(),
        deletedByUserId: params.adminUserId,
      },
    });
    if (done.count === 0) return; // otro reintento simultáneo ya lo cerró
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
  return { status: "DELETED" as const };
}
