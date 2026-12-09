// Lectura de comprobantes de pago: quién puede verlos y registro de los
// accesos administrativos.
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/services/audit";
import type { UserRole } from "@/generated/prisma/enums";

export async function openReceipt(
  viewer: { id: string; role: UserRole; agentProfileId: string | null },
  purchaseId: string,
  log: typeof logAudit = logAudit,
): Promise<{ status: 200; data: Uint8Array } | { status: 403 | 404 }> {
  const purchase = await prisma.creditPurchaseRequest.findUnique({
    where: { id: purchaseId },
    select: { agentId: true, receiptImageData: true },
  });
  if (!purchase || !purchase.receiptImageData) return { status: 404 };

  const isAdmin = viewer.role === "ADMIN";
  const isOwner = viewer.agentProfileId !== null && viewer.agentProfileId === purchase.agentId;
  if (!isAdmin && !isOwner) return { status: 403 };

  // Si el acceso administrativo no puede registrarse, no se entrega.
  if (isAdmin) {
    await log({
      userId: viewer.id,
      action: "RECEIPT_ACCESSED",
      entityType: "CreditPurchaseRequest",
      entityId: purchaseId,
    });
  }
  return { status: 200, data: new Uint8Array(purchase.receiptImageData) };
}
