import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { uploadEvidence, EvidenceError } from "@/lib/services/evidence";
import { getEvidenceStorage, StorageNotConfiguredError } from "@/lib/storage";
import { EVIDENCE_MAX_FILE_BYTES } from "@/lib/fileRules";

// Margen para las cabeceras del formulario multipart.
const MAX_REQUEST_BYTES = EVIDENCE_MAX_FILE_BYTES + 64 * 1024;

const error = (message: string, status: number) =>
  NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );

// Las rutas API no tienen la comprobación de origen de las Server Actions.
function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return error("Origen no permitido.", 403);

  const user = await getCurrentUser();
  if (!user) return error("Inicia sesión.", 401);
  if (user.role !== "AGENT" || !user.agentProfileId) return error("No autorizado.", 403);

  // Se rechaza por tamaño antes de leer el cuerpo.
  const length = Number(req.headers.get("content-length"));
  if (!Number.isFinite(length) || length <= 0) return error("Falta el tamaño del envío.", 411);
  if (length > MAX_REQUEST_BYTES) return error("El archivo no puede pesar más de 10MB.", 413);

  try {
    const storage = await getEvidenceStorage();
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    const refundRequestId = form?.get("refundRequestId");
    if (!(file instanceof File) || typeof refundRequestId !== "string") {
      return error("Envío no válido.", 400);
    }
    const created = await uploadEvidence(
      {
        agentUserId: user.id,
        agentProfileId: user.agentProfileId,
        refundRequestId,
        fileName: file.name,
        declaredType: file.type,
        bytes: new Uint8Array(await file.arrayBuffer()),
      },
      storage,
    );
    return NextResponse.json(created, { status: 201 });
  } catch (e) {
    if (e instanceof StorageNotConfiguredError) return error(e.message, 503);
    if (e instanceof EvidenceError) return error(e.message, e.status);
    console.error("Fallo al subir una evidencia", e);
    return error("No se pudo subir el archivo.", 500);
  }
}
