import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { secureFileResponse } from "@/lib/secureFileResponse";

// El comprobante es información privada (sección 7): solo el agente dueño
// de la compra o un admin pueden verlo. No hay ninguna URL pública/estática
// involucrada — este endpoint es el único lugar que lee los bytes, y el
// check de rol/ownership corre acá, server-side, antes de devolverlos.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser();
  if (!user) {
    return new NextResponse(null, { status: 401 });
  }

  const { id } = await params;
  const purchase = await prisma.creditPurchaseRequest.findUnique({
    where: { id },
    select: {
      agentId: true,
      receiptImageData: true,
    },
  });

  if (!purchase || !purchase.receiptImageData) {
    return new NextResponse(null, { status: 404 });
  }

  const isOwner = user.agentProfileId === purchase.agentId;
  if (user.role !== "ADMIN" && !isOwner) {
    return new NextResponse(null, { status: 403 });
  }

  // Los comprobantes antiguos podían ser de cualquier tipo declarado por el
  // cliente: secureFileResponse decide por el contenido y fuerza la descarga
  // de todo lo que no sea una imagen reconocida. No se modifican ni borran.
  return secureFileResponse(new Uint8Array(purchase.receiptImageData), `comprobante-${id}`);
}
