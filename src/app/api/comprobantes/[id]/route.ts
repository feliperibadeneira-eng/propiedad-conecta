import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { openReceipt } from "@/lib/services/receipts";
import { secureFileResponse } from "@/lib/secureFileResponse";

// El comprobante es información privada (sección 7): solo el agente dueño
// de la compra o un admin pueden verlo. No hay ninguna URL pública/estática
// involucrada — este endpoint es el único lugar que entrega los bytes, y el
// check de rol/ownership corre server-side (openReceipt), que además registra
// los accesos administrativos.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser();
  if (!user) {
    return new NextResponse(null, { status: 401 });
  }

  const { id } = await params;
  const receipt = await openReceipt(user, id);
  if (receipt.status !== 200) {
    return new NextResponse(null, { status: receipt.status });
  }

  // Los comprobantes antiguos podían ser de cualquier tipo declarado por el
  // cliente: secureFileResponse decide por el contenido y fuerza la descarga
  // de todo lo que no sea una imagen reconocida. No se modifican ni borran.
  return secureFileResponse(new Uint8Array(receipt.data), `comprobante-${id}`);
}
