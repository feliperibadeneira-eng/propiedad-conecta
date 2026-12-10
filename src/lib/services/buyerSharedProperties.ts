import { prisma } from "@/lib/db";
import type { Prisma, OperationType, PropertyStatus, PropertyType } from "@/generated/prisma/client";
import { OCCUPYING_STATUSES } from "@/lib/services/constants";
import { parsePropertySnapshot } from "@/lib/propertySnapshot";

// Lo que el comprador ve de una propiedad que un agente le compartió, y qué
// fotos puede abrir. Es el único lugar donde se decide, para que la tarjeta, el
// visor, el chat y la ruta de fotos digan siempre lo mismo.
//
//  - Normalmente ve la propiedad como está hoy (con sus fotos vigentes).
//  - Desde que el lead tiene una solicitud de devolución (aunque la rechacen) ve
//    solo la versión que se compartió (la copia guardada en el mensaje), nunca
//    lo que el agente cambie después: así no puede aparecer, tras la solicitud,
//    información nueva escondida en una foto. Si ese envío no tiene copia con
//    lista de fotos, no se muestran fotos.
//  - Las fotos solo se ven mientras el lead siga activo (OCCUPYING_STATUSES).

export type BuyerPropertyView = {
  title: string;
  // Texto, no Decimal: esta vista cruza a componentes de cliente.
  price: string;
  status: PropertyStatus;
  operationType: OperationType;
  propertyType: PropertyType;
  provincia: string;
  ciudad: string;
  sector: string | null;
  squareMeters: number;
  bedrooms: number | null;
  bathrooms: number | null;
  // Identificadores de las fotos que puede abrir, en orden.
  photoIds: string[];
};

export type BuyerSharedProperty = {
  shareId: string;
  sentAt: Date;
  // true = se muestra la versión compartida y no la actual.
  frozen: boolean;
  // Cuándo se guardó la copia que se muestra (solo con frozen).
  versionDate: Date | null;
  // Null = la propiedad ya no existe.
  property: BuyerPropertyView | null;
};

export const BUYER_PROPERTY_SELECT = {
  id: true,
  title: true,
  price: true,
  status: true,
  operationType: true,
  propertyType: true,
  provincia: true,
  ciudad: true,
  sector: true,
  squareMeters: true,
  bedrooms: true,
  bathrooms: true,
  images: { where: { retiredAt: null }, orderBy: { sortOrder: "asc" }, select: { id: true } },
} satisfies Prisma.PropertySelect;

// La copia (propertySnapshot) se lee aquí en el servidor y solo se entrega la
// vista reducida de arriba: la copia completa es del administrador.
export const BUYER_SHARE_SELECT = {
  id: true,
  sentAt: true,
  property: { select: BUYER_PROPERTY_SELECT },
  messages: {
    where: { type: "PROPERTY_SHARE" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 1,
    select: { propertySnapshot: true },
  },
} satisfies Prisma.PropertyShareSelect;

export type BuyerShareRow = Prisma.PropertyShareGetPayload<{ select: typeof BUYER_SHARE_SELECT }>;

// Estado del lead que decide qué se muestra.
export type BuyerLeadState = { status: string; refundRequestCount: number };

export function viewShareForBuyer(share: BuyerShareRow, lead: BuyerLeadState): BuyerSharedProperty {
  const frozen = lead.refundRequestCount > 0;
  const photosOpen = (OCCUPYING_STATUSES as string[]).includes(lead.status);
  const live = share.property;
  const base = { shareId: share.id, sentAt: share.sentAt };

  if (!frozen) {
    return {
      ...base,
      frozen: false,
      versionDate: null,
      property: live
        ? {
            title: live.title,
            price: live.price.toFixed(2),
            status: live.status,
            operationType: live.operationType,
            propertyType: live.propertyType,
            provincia: live.provincia,
            ciudad: live.ciudad,
            sector: live.sector,
            squareMeters: live.squareMeters,
            bedrooms: live.bedrooms,
            bathrooms: live.bathrooms,
            photoIds: photosOpen ? live.images.map((i) => i.id) : [],
          }
        : null,
    };
  }

  const snapshot = parsePropertySnapshot(share.messages[0]?.propertySnapshot);
  if (snapshot) {
    return {
      ...base,
      frozen: true,
      versionDate: new Date(snapshot.capturedAt),
      property: {
        title: snapshot.title,
        price: snapshot.price,
        status: snapshot.status,
        operationType: snapshot.operationType,
        propertyType: snapshot.propertyType,
        provincia: snapshot.provincia,
        ciudad: snapshot.ciudad,
        sector: snapshot.sector,
        squareMeters: snapshot.squareMeters,
        bedrooms: snapshot.bedrooms,
        bathrooms: snapshot.bathrooms,
        photoIds: photosOpen ? (snapshot.photoIds ?? []) : [],
      },
    };
  }

  // Con devolución pero sin copia de ese envío (anterior a las copias): no hay
  // forma de saber qué fotos se compartieron, así que no se muestra ninguna.
  return {
    ...base,
    frozen: true,
    versionDate: null,
    property: live
      ? {
          title: live.title,
          price: live.price.toFixed(2),
          status: live.status,
          operationType: live.operationType,
          propertyType: live.propertyType,
          provincia: live.provincia,
          ciudad: live.ciudad,
          sector: live.sector,
          squareMeters: live.squareMeters,
          bedrooms: live.bedrooms,
          bathrooms: live.bathrooms,
          photoIds: [],
        }
      : null,
  };
}

// ¿Puede este comprador abrir esta foto? Sí si figura entre las fotos que ve de
// alguna propiedad que le compartieron.
export async function buyerMaySeePhoto(buyerProfileId: string, imageId: string): Promise<boolean> {
  const shares = await prisma.propertyShare.findMany({
    where: {
      leadPurchase: { request: { buyerId: buyerProfileId } },
      property: { images: { some: { id: imageId } } },
    },
    select: {
      ...BUYER_SHARE_SELECT,
      leadPurchase: { select: { status: true, _count: { select: { refundRequests: true } } } },
    },
  });
  return shares.some((share) =>
    viewShareForBuyer(share, {
      status: share.leadPurchase.status,
      refundRequestCount: share.leadPurchase._count.refundRequests,
    }).property?.photoIds.includes(imageId),
  );
}

// Para el chat: el título con el que se muestra una propiedad compartida. Con
// devolución solicitada, el de la versión compartida (el agente no puede
// cambiar después lo que el comprador lee en el chat).
export async function sharedTitlesForBuyerChat(
  leadPurchaseId: string,
  propertyShareIds: string[],
): Promise<Map<string, string> | null> {
  if (propertyShareIds.length === 0) return null;
  const refunds = await prisma.refundRequest.count({ where: { leadPurchaseId } });
  if (refunds === 0) return null; // sin devolución: vale el título actual
  const messages = await prisma.conversationMessage.findMany({
    where: { propertyShareId: { in: propertyShareIds }, type: "PROPERTY_SHARE" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { propertyShareId: true, propertySnapshot: true },
  });
  const titles = new Map<string, string>();
  for (const m of messages) {
    if (!m.propertyShareId || titles.has(m.propertyShareId)) continue;
    const snapshot = parsePropertySnapshot(m.propertySnapshot);
    if (snapshot) titles.set(m.propertyShareId, snapshot.title);
  }
  return titles;
}
