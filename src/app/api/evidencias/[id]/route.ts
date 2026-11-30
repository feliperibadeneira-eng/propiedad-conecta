import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { openEvidenceForDownload, EvidenceError } from "@/lib/services/evidence";
import { getEvidenceStorage, StorageNotConfiguredError } from "@/lib/storage";
import { secureFileResponse } from "@/lib/secureFileResponse";

const empty = (status: number) =>
  new NextResponse(null, { status, headers: { "Cache-Control": "private, no-store" } });

// Único camino para leer una evidencia: no existen URLs públicas ni enlaces
// firmados. La sesión, el dueño y el estado se comprueban en cada descarga.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return empty(401);

  const { id } = await params;
  try {
    const file = await openEvidenceForDownload(user, id, await getEvidenceStorage());
    return secureFileResponse(new Uint8Array(file.data), file.fileName);
  } catch (e) {
    if (e instanceof StorageNotConfiguredError) return empty(503);
    if (e instanceof EvidenceError) return empty(e.status);
    console.error("Fallo al descargar una evidencia", e);
    return empty(500);
  }
}
