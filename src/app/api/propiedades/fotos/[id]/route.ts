import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getPropertyImageForViewer } from "@/lib/services/propertyImageAccess";
import { secureFileResponse } from "@/lib/secureFileResponse";

// Las fotos de una propiedad son privadas: este endpoint es el único lugar que
// lee los bytes, y quién puede verlas se decide en getPropertyImageForViewer
// (agente dueño; administrador solo para casos de devolución; comprador solo las
// de lo que le compartieron), siempre en el servidor y antes de devolver nada.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser();
  if (!user) {
    return new NextResponse(null, { status: 401 });
  }

  const { id } = await params;
  const result = await getPropertyImageForViewer(
    {
      id: user.id,
      role: user.role,
      agentProfileId: user.agentProfileId,
      buyerProfileId: user.buyerProfileId,
    },
    id,
  );
  if (!result.ok) {
    return new NextResponse(null, { status: result.status });
  }

  return secureFileResponse(result.data, `foto-${id}`);
}
