// Expediente de un caso de devolución para el administrador: la conversación
// entre agente y comprador, el historial de estados del lead y los contactos
// revelados.
//
// Reglas (plan v2, R8 y decisión 13):
//  - La única entrada es el id de la SOLICITUD DE DEVOLUCIÓN. No hay forma de
//    abrir un chat por lead ni por conversación: sin devolución no hay acceso.
//  - Solo administradores activos. El rol se comprueba aquí contra la base de
//    datos, aunque la página ya haya pedido un administrador: cada capa repite
//    la comprobación.
//  - Disponible mientras exista el expediente, también con el caso ya decidido.
//  - SOLO LECTURA. Nunca marca mensajes como leídos (readAt lo ve el agente y
//    el comprador) y no escribe nada salvo el registro del propio acceso.
//  - Cada consulta deja un AuditLog, en la MISMA transacción que la lectura: si
//    no se puede registrar el acceso, no se entrega nada. El registro no guarda
//    texto de los mensajes.
//  - El administrador ve el original completo (decisión 8).
//  - Integridad: el expediente muestra la conversación tal como quedó guardada,
//    nada de lo que se calcula aquí la modifica, y marca dónde se pidió la
//    devolución para distinguir lo anterior de lo posterior. Una propiedad
//    compartida se enseña tal como estaba al compartirse (copia guardada en el
//    mensaje) y se avisa de lo que cambió desde entonces. Los mensajes
//    anteriores a las copias no la tienen: se enseñan con los datos de hoy y,
//    si la propiedad cambió después, con la fecha del cambio.
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/services/audit";
import { buyerContactRevealRequired } from "@/lib/services/contactAccess";
import { buildCaseTimeline } from "@/lib/refundTimeline";
import {
  describePropertyChanges,
  parsePropertySnapshot,
  PROPERTY_SNAPSHOT_SELECT,
  type PropertyChange,
} from "@/lib/propertySnapshot";

export class AdminCaseError extends Error {}

export const ADMIN_CHAT_VIEWED = "ADMIN_CHAT_VIEWED";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

// Posición dentro de la conversación: "los mensajes anteriores a este". Es la
// misma paginación por (fecha, id) que usan las partes; el id solo desempata
// mensajes con la misma fecha. La consulta siempre filtra por la conversación
// del caso, así que un cursor ajeno no puede sacar mensajes de otra.
export type CaseCursor = { createdAt: Date; id: string };

export function encodeCaseCursor(cursor: CaseCursor): string {
  return `${cursor.createdAt.getTime()}_${cursor.id}`;
}

export function parseCaseCursor(raw: string | null | undefined): CaseCursor | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const match = raw.match(/^(\d{1,15})_([0-9a-fA-F-]{8,64})$/);
  if (!match) throw new AdminCaseError("La posición indicada no es válida.");
  const createdAt = new Date(Number(match[1]));
  if (Number.isNaN(createdAt.getTime())) throw new AdminCaseError("La posición indicada no es válida.");
  return { createdAt, id: match[2] };
}

async function assertActiveAdmin(tx: Pick<typeof prisma, "user">, adminUserId: string) {
  const admin = await tx.user.findUnique({
    where: { id: adminUserId },
    select: { id: true, role: true, active: true },
  });
  if (!admin || admin.role !== "ADMIN" || !admin.active) {
    throw new AdminCaseError("No autorizado.");
  }
  return admin;
}

export async function getRefundCaseForAdmin(params: {
  adminUserId: string;
  refundRequestId: string;
  cursor?: CaseCursor | null;
  limit?: number;
}) {
  const limit = Math.min(Math.max(params.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const cursor = params.cursor ?? null;

  return prisma.$transaction(async (tx) => {
    const admin = await assertActiveAdmin(tx, params.adminUserId);

    const refund = await tx.refundRequest.findUnique({
      where: { id: params.refundRequestId },
      include: {
        requestedBy: { select: { id: true, name: true, role: true } },
        decidedBy: { select: { id: true, name: true } },
        leadPurchase: {
          include: {
            request: {
              select: {
                operationType: true,
                propertyType: true,
                provincia: true,
                ciudad: true,
                sector: true,
                buyerId: true,
                // Lo que escribió al publicar la solicitud (puede diferir de su cuenta).
                contactName: true,
                contactPhone: true,
                contactEmail: true,
                contactPreference: true,
                createdAt: true,
                buyer: {
                  select: {
                    user: {
                      select: { id: true, name: true, email: true, phone: true, active: true, createdAt: true },
                    },
                  },
                },
              },
            },
            agent: { select: { user: { select: { id: true, name: true } } } },
          },
        },
      },
    });
    if (!refund) throw new AdminCaseError("No existe ese caso de devolución.");
    const lead = refund.leadPurchase;

    const conversation = await tx.conversation.findUnique({
      where: { leadPurchaseId: lead.id },
      select: { id: true },
    });

    // Cuánto historial tiene este comprador en la plataforma: ayuda a ver si el caso
    // es aislado o un patrón. Solo cuentas, sin leer nada más.
    const buyerId = lead.request.buyerId;
    const [buyerRequests, buyerLeadsSold, buyerRefunds, buyerRefundsApproved] = await Promise.all([
      tx.propertyRequest.count({ where: { buyerId } }),
      tx.leadPurchase.count({ where: { request: { buyerId } } }),
      tx.refundRequest.count({ where: { leadPurchase: { request: { buyerId } } } }),
      tx.refundRequest.count({ where: { status: "APPROVED", leadPurchase: { request: { buyerId } } } }),
    ]);

    let page: Awaited<ReturnType<typeof readMessages>> = { messages: [], olderCursor: null };
    if (conversation) page = await readMessages(tx, conversation.id, cursor, limit);

    // Dónde se pidió la devolución dentro de la conversación: justo antes del
    // primer mensaje enviado desde ese momento (mismo orden que la paginación:
    // fecha y luego id). Sin mensajes posteriores, la marca va al final de la
    // última página. Solo lecturas: no toca ningún mensaje.
    let firstAfterRequestId: string | null = null;
    let messagesAfterRequest = 0;
    if (conversation) {
      const firstAfter = await tx.conversationMessage.findFirst({
        where: { conversationId: conversation.id, createdAt: { gte: refund.requestedAt } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      });
      firstAfterRequestId = firstAfter?.id ?? null;
      messagesAfterRequest = await tx.conversationMessage.count({
        where: { conversationId: conversation.id, createdAt: { gte: refund.requestedAt } },
      });
    }

    // Fotos que aparecen en las copias de esta página: cuáles se conservan y
    // cuándo se retiraron. Una sola consulta, sin leer los archivos.
    const sharedPhotoIds = new Set<string>();
    for (const m of page.messages) {
      if (m.type !== "PROPERTY_SHARE") continue;
      parsePropertySnapshot(m.propertySnapshot)?.photoIds?.forEach((id) => sharedPhotoIds.add(id));
    }
    const photoRows = sharedPhotoIds.size
      ? await tx.propertyImage.findMany({
          where: { id: { in: [...sharedPhotoIds] } },
          select: { id: true, retiredAt: true },
        })
      : [];
    const retiredAtByPhotoId = new Map(photoRows.map((r) => [r.id, r.retiredAt]));

    const statusHistory = await tx.leadStatusHistory.findMany({
      where: { leadPurchaseId: lead.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const reveals = await tx.contactRevealEvent.findMany({
      where: { leadPurchaseId: lead.id },
      orderBy: [{ revealedAt: "asc" }, { id: "asc" }],
      include: { revealedBy: { select: { id: true, name: true, role: true } } },
    });

    // Datos del chat para la línea de tiempo: quién escribió primero, cuántos
    // mensajes, y cuándo abrió el comprador la conversación (readAt de los
    // mensajes del agente). Solo conteos y fechas: ningún texto, ninguna escritura.
    const agentUserId = lead.agent.user.id;
    const buyerUserId = lead.request.buyer.user.id;
    let agentStats = { count: 0, first: null as Date | null, firstReadByBuyer: null as Date | null };
    let buyerStats = { count: 0, first: null as Date | null };
    if (conversation) {
      const agentAgg = await tx.conversationMessage.aggregate({
        where: { conversationId: conversation.id, senderUserId: agentUserId },
        _count: { _all: true },
        _min: { createdAt: true },
      });
      const agentReadAgg = await tx.conversationMessage.aggregate({
        where: { conversationId: conversation.id, senderUserId: agentUserId, readAt: { not: null } },
        _min: { readAt: true },
      });
      const buyerAgg = await tx.conversationMessage.aggregate({
        where: { conversationId: conversation.id, senderUserId: buyerUserId },
        _count: { _all: true },
        _min: { createdAt: true },
      });
      agentStats = {
        count: agentAgg._count._all,
        first: agentAgg._min.createdAt,
        firstReadByBuyer: agentReadAgg._min.readAt,
      };
      buyerStats = { count: buyerAgg._count._all, first: buyerAgg._min.createdAt };
    }
    const timeline = buildCaseTimeline({
      purchasedAt: lead.purchasedAt,
      contactVisibleFromPurchase: !buyerContactRevealRequired(lead.purchasedAt),
      contactedAt: lead.contactedAt,
      refundRequestedAt: refund.requestedAt,
      refundCategory: refund.category,
      agentMessages: agentStats,
      buyerMessages: buyerStats,
      reveals: reveals.map((r) => ({
        direction: r.direction,
        method: r.method,
        revealedAt: r.revealedAt,
      })),
    });

    // Propiedades que figuran como compartidas pero no tienen mensaje en el chat:
    // se compartieron antes de que el envío dejara mensaje y copia. De ellas no hay
    // copia de lo que vio el comprador, así que se muestran con los datos de hoy.
    // Solo lectura, y solo las de este lead.
    const unannouncedShares = await tx.propertyShare.findMany({
      where: { leadPurchaseId: lead.id, messages: { none: {} } },
      orderBy: [{ sentAt: "asc" }, { id: "asc" }],
      take: 100,
      select: { id: true, sentAt: true, property: { select: PROPERTY_SNAPSHOT_SELECT } },
    });

    // LeadStatusHistory guarda el id de quien hizo el cambio sin relación con User.
    const changerIds = [
      ...new Set(statusHistory.map((h) => h.changedByUserId).filter((id): id is string => !!id)),
    ];
    const changers = changerIds.length
      ? await tx.user.findMany({
          where: { id: { in: changerIds } },
          select: { id: true, name: true, role: true },
        })
      : [];
    const changerById = new Map(changers.map((u) => [u.id, u]));

    // Sin texto de mensajes: solo qué caso, cuándo y cuántos mensajes se
    // entregaron en esta consulta.
    await logAudit(
      {
        userId: admin.id,
        action: ADMIN_CHAT_VIEWED,
        entityType: "RefundRequest",
        entityId: refund.id,
        metadata: {
          leadPurchaseId: lead.id,
          refundStatus: refund.status,
          scope: cursor ? "older" : "latest",
          messageCount: page.messages.length,
        },
      },
      tx,
    );

    return {
      refund: {
        id: refund.id,
        category: refund.category,
        reason: refund.reason,
        evidence: refund.evidence,
        status: refund.status,
        requestedAt: refund.requestedAt,
        requestedBy: refund.requestedBy,
        decidedAt: refund.decidedAt,
        decidedBy: refund.decidedBy,
        decisionReason: refund.decisionReason,
      },
      lead: {
        id: lead.id,
        status: lead.status,
        purchasedAt: lead.purchasedAt,
        request: {
          id: lead.requestId,
          operationType: lead.request.operationType,
          propertyType: lead.request.propertyType,
          provincia: lead.request.provincia,
          ciudad: lead.request.ciudad,
          sector: lead.request.sector,
        },
        agent: lead.agent.user,
        buyer: {
          ...lead.request.buyer.user,
          // Lo que el comprador escribió en esta solicitud.
          requestContact: {
            name: lead.request.contactName,
            phone: lead.request.contactPhone,
            email: lead.request.contactEmail,
            preference: lead.request.contactPreference,
            publishedAt: lead.request.createdAt,
          },
          history: {
            requests: buyerRequests,
            leadsSold: buyerLeadsSold,
            refunds: buyerRefunds,
            refundsApproved: buyerRefundsApproved,
          },
        },
      },
      hasConversation: conversation !== null,
      timeline,
      messages: page.messages.map((m) => toAdminMessage(m, retiredAtByPhotoId)),
      olderCursor: page.olderCursor,
      refundMarker: {
        // La marca se dibuja antes de este mensaje, si está en la página.
        beforeMessageId: firstAfterRequestId,
        // Sin mensajes posteriores: va al final, solo en la última página.
        atEnd: conversation !== null && firstAfterRequestId === null && cursor === null,
        messagesAfterRequest,
      },
      sharesWithoutMessage: unannouncedShares.map(toUnannouncedShare),
      statusHistory: statusHistory.map((h) => ({
        id: h.id,
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        reason: h.reason,
        createdAt: h.createdAt,
        changedBy: h.changedByUserId ? (changerById.get(h.changedByUserId) ?? null) : null,
      })),
      contactReveals: reveals.map((r) => ({
        id: r.id,
        direction: r.direction,
        method: r.method,
        path: r.path,
        revealedAt: r.revealedAt,
        revealedBy: r.revealedBy,
      })),
    };
  });
}

// Lo que el administrador ve de una propiedad compartida.
//  - "snapshot": los datos guardados al compartirla, más lo que cambió desde entonces.
//  - "current": mensaje anterior a las copias; son los datos de hoy.
export type SharedPropertyView = {
  source: "snapshot" | "current";
  title: string;
  price: string;
  ciudad: string;
  capturedAt: Date | null;
  changes: PropertyChange[];
  propertyGone: boolean;
  // Fotos de lo que se compartió. Null en los mensajes anteriores a las copias.
  photos: SharedPhotosView | null;
};

// Las fotos tal como estaban al compartir la propiedad.
//  - `original`: lista ordenada, o null si la copia es anterior a la lista de
//    fotos (solo se sabe cuántas había: `originalCount`).
//  - `stored`: el archivo sigue guardado; `retiredAt`: el agente la quitó de la
//    propiedad en esa fecha (se conserva para este caso).
//  - `addedAfter`: fotos vigentes hoy que no estaban al compartir.
export type SharedPhotosView = {
  original: { id: string; stored: boolean; retiredAt: Date | null }[] | null;
  originalCount: number;
  addedAfter: string[];
};

// Una propiedad compartida que no tiene mensaje en el chat (ver arriba). `title`,
// `price` y `ciudad` son los de hoy; `modifiedAfterShareAt` es la fecha del último
// cambio de la propiedad si fue posterior al envío.
export type UnannouncedShareView = {
  id: string;
  sentAt: Date;
  title: string | null;
  price: string | null;
  ciudad: string | null;
  propertyGone: boolean;
  modifiedAfterShareAt: Date | null;
};

function toUnannouncedShare(row: {
  id: string;
  sentAt: Date;
  property: { title: string; price: { toFixed(digits: number): string }; ciudad: string; updatedAt: Date } | null;
}): UnannouncedShareView {
  const live = row.property;
  return {
    id: row.id,
    sentAt: row.sentAt,
    title: live?.title ?? null,
    price: live ? live.price.toFixed(2) : null,
    ciudad: live?.ciudad ?? null,
    propertyGone: live === null,
    modifiedAfterShareAt: live && live.updatedAt.getTime() > row.sentAt.getTime() ? live.updatedAt : null,
  };
}

type MessageRow = Awaited<ReturnType<typeof readMessages>>["messages"][number];

// Convierte una fila leída en lo que se entrega. Solo lee: no escribe nada.
function toAdminMessage(row: MessageRow, retiredAtByPhotoId: Map<string, Date | null>) {
  const { propertySnapshot, ...m } = row;
  const live = m.propertyShare?.property ?? null;
  const snapshot = m.type === "PROPERTY_SHARE" ? parsePropertySnapshot(propertySnapshot) : null;

  let sharedProperty: SharedPropertyView | null = null;
  if (snapshot) {
    sharedProperty = {
      source: "snapshot",
      title: snapshot.title,
      price: snapshot.price,
      ciudad: snapshot.ciudad,
      capturedAt: new Date(snapshot.capturedAt),
      changes: live ? describePropertyChanges(snapshot, live) : [],
      propertyGone: live === null,
      photos: describeSharedPhotos(snapshot, live, retiredAtByPhotoId),
    };
  } else if (m.type === "PROPERTY_SHARE" && live) {
    sharedProperty = {
      source: "current",
      title: live.title,
      price: live.price.toFixed(2),
      ciudad: live.ciudad,
      capturedAt: null,
      changes: [],
      propertyGone: false,
      photos: null,
    };
  }

  return {
    ...m,
    sharedProperty,
    // Solo sin copia: fecha del último cambio de la propiedad, si fue posterior
    // al mensaje (lo que se enseña de ella es lo de hoy). Con copia, el aviso
    // son las diferencias concretas de `sharedProperty.changes`.
    propertyModifiedAfterShareAt:
      !snapshot && live && live.updatedAt.getTime() > m.createdAt.getTime() ? live.updatedAt : null,
  };
}

function describeSharedPhotos(
  snapshot: NonNullable<ReturnType<typeof parsePropertySnapshot>>,
  live: { images: { id: string }[] } | null,
  retiredAtByPhotoId: Map<string, Date | null>,
): SharedPhotosView {
  const ids = snapshot.photoIds ?? null;
  return {
    original: ids
      ? ids.map((id) => ({
          id,
          stored: retiredAtByPhotoId.has(id),
          retiredAt: retiredAtByPhotoId.get(id) ?? null,
        }))
      : null,
    originalCount: snapshot.photoCount,
    addedAfter: ids && live ? live.images.filter((i) => !ids.includes(i.id)).map((i) => i.id) : [],
  };
}

type Reader = Pick<typeof prisma, "conversationMessage">;

// Más recientes primero al consultar (para poder paginar hacia atrás) y
// ascendente al devolver, listo para mostrar. Solo `findMany`: nunca toca readAt.
async function readMessages(
  db: Reader,
  conversationId: string,
  cursor: CaseCursor | null,
  limit: number,
) {
  const rows = await db.conversationMessage.findMany({
    where: {
      conversationId,
      ...(cursor
        ? {
            OR: [
              { createdAt: { lt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { lt: cursor.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    include: {
      sender: { select: { id: true, name: true, role: true } },
      propertyShare: {
        select: { property: { select: PROPERTY_SNAPSHOT_SELECT } },
      },
    },
  });
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const oldest = pageRows[pageRows.length - 1];
  return {
    messages: [...pageRows].reverse(),
    olderCursor: hasMore && oldest ? { createdAt: oldest.createdAt, id: oldest.id } : null,
  };
}
