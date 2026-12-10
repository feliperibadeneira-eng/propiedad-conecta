import { prisma } from "@/lib/db";
import type { ContactPreference } from "@/generated/prisma/enums";
import { logAudit } from "./audit";

export type BuyerContact = { phone: string; contactPreference: ContactPreference };

// Contacto que el comprador tiene hoy en su cuenta. El teléfono se guarda en dos
// sitios desde el registro (User.phone y BuyerProfile.whatsapp); el del perfil
// manda y el de la cuenta es el respaldo.
export async function getBuyerContact(buyerProfileId: string): Promise<BuyerContact> {
  const profile = await prisma.buyerProfile.findUniqueOrThrow({
    where: { id: buyerProfileId },
    select: { whatsapp: true, contactPreference: true, user: { select: { phone: true } } },
  });
  return {
    phone: profile.whatsapp ?? profile.user.phone ?? "",
    contactPreference: profile.contactPreference,
  };
}

export type UpdateBuyerContactResult = {
  changed: boolean;
  // Solicitudes activas a las que se copió el cambio.
  requestsUpdated: number;
  // Solicitudes que no se tocaron porque tienen una devolución en revisión: el
  // número que se les llamó es parte de lo que se revisa.
  requestsKept: number;
};

// Cambia el teléfono/WhatsApp y la preferencia de contacto del comprador y los
// copia a sus solicitudes activas (no CERRADA), para que el agente no siga viendo
// el dato viejo. Todo en una transacción, con el cambio anotado en el registro de
// auditoría. El nombre y el correo de acceso no se tocan aquí.
export async function updateBuyerContact(params: {
  userId: string;
  buyerProfileId: string;
  phone: string;
  contactPreference: ContactPreference;
}): Promise<UpdateBuyerContactResult> {
  return prisma.$transaction(async (tx) => {
    const profile = await tx.buyerProfile.findFirstOrThrow({
      where: { id: params.buyerProfileId, userId: params.userId },
      select: { whatsapp: true, contactPreference: true, user: { select: { phone: true } } },
    });
    const phoneBefore = profile.whatsapp ?? profile.user.phone ?? "";
    const preferenceBefore = profile.contactPreference;

    if (phoneBefore === params.phone && preferenceBefore === params.contactPreference) {
      return { changed: false, requestsUpdated: 0, requestsKept: 0 };
    }

    await tx.user.update({ where: { id: params.userId }, data: { phone: params.phone } });
    await tx.buyerProfile.update({
      where: { id: params.buyerProfileId },
      data: { whatsapp: params.phone, contactPreference: params.contactPreference },
    });

    const active = { buyerId: params.buyerProfileId, status: { not: "CERRADA" as const } };
    const requestsKept = await tx.propertyRequest.count({
      where: { ...active, purchases: { some: { status: "REFUND_REQUESTED" } } },
    });
    const { count: requestsUpdated } = await tx.propertyRequest.updateMany({
      where: { ...active, purchases: { none: { status: "REFUND_REQUESTED" } } },
      data: { contactPhone: params.phone, contactPreference: params.contactPreference },
    });

    await logAudit(
      {
        userId: params.userId,
        action: "BUYER_CONTACT_UPDATED",
        entityType: "BuyerProfile",
        entityId: params.buyerProfileId,
        metadata: {
          phoneBefore,
          phoneAfter: params.phone,
          preferenceBefore,
          preferenceAfter: params.contactPreference,
          requestsUpdated,
          requestsKept,
        },
      },
      tx,
    );

    return { changed: true, requestsUpdated, requestsKept };
  });
}
