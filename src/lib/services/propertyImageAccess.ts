import { prisma } from "@/lib/db";
import { buyerMaySeePhoto } from "@/lib/services/buyerSharedProperties";

// Quién puede ver los bytes de una foto de propiedad. Este es el único lugar
// donde se decide: la ruta /api/propiedades/fotos/[id] solo llama a esta función.
//
//  - El agente dueño ve las fotos vigentes de sus propiedades. Una foto que
//    retiró deja de verse para él (se conserva, pero no es suya para mostrar).
//  - El administrador ve cualquier foto, retirada o no, de una propiedad que se
//    compartió en un lead con solicitud de devolución: es lo que necesita para
//    revisar el caso. Ninguna otra foto.
//  - El comprador ve las fotos de las propiedades que un agente le compartió
//    mientras ese lead siga activo; qué fotos exactamente (las actuales o, si ya
//    hay una devolución solicitada, las de la versión compartida) lo decide
//    buyerSharedProperties.ts.
//  - Nadie más.
export type PhotoViewer = {
  id: string;
  role: "BUYER" | "AGENT" | "ADMIN";
  agentProfileId: string | null;
  buyerProfileId: string | null;
};

export type PhotoAccessResult =
  | { ok: true; data: Uint8Array }
  | { ok: false; status: 403 | 404 };

export async function getPropertyImageForViewer(
  viewer: PhotoViewer,
  imageId: string,
): Promise<PhotoAccessResult> {
  const image = await prisma.propertyImage.findUnique({
    where: { id: imageId },
    select: {
      data: true,
      retiredAt: true,
      property: { select: { agentId: true } },
    },
  });
  if (!image) return { ok: false, status: 404 };

  if (viewer.role === "AGENT" && viewer.agentProfileId && viewer.agentProfileId === image.property.agentId) {
    // Una foto retirada es, para su dueño, una foto que ya no existe.
    return image.retiredAt ? { ok: false, status: 404 } : { ok: true, data: new Uint8Array(image.data) };
  }

  if (viewer.role === "ADMIN" && (await isPartOfRefundCase(imageId))) {
    return { ok: true, data: new Uint8Array(image.data) };
  }

  if (viewer.role === "BUYER" && viewer.buyerProfileId && (await buyerMaySeePhoto(viewer.buyerProfileId, imageId))) {
    return { ok: true, data: new Uint8Array(image.data) };
  }

  return { ok: false, status: 403 };
}

// ¿La propiedad de esta foto se compartió en algún lead que tiene (o tuvo) una
// solicitud de devolución? Sin importar cómo terminó la solicitud.
async function isPartOfRefundCase(imageId: string): Promise<boolean> {
  const found = await prisma.propertyShare.findFirst({
    where: {
      leadPurchase: { refundRequests: { some: {} } },
      property: { images: { some: { id: imageId } } },
    },
    select: { id: true },
  });
  return found !== null;
}
