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
//    compartida se enseña con sus datos de hoy; si cambió después de
//    compartirse, se avisa con la fecha del cambio.
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/services/audit";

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
                buyer: { select: { user: { select: { id: true, name: true } } } },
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

    const statusHistory = await tx.leadStatusHistory.findMany({
      where: { leadPurchaseId: lead.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const reveals = await tx.contactRevealEvent.findMany({
      where: { leadPurchaseId: lead.id },
      orderBy: [{ revealedAt: "asc" }, { id: "asc" }],
      include: { revealedBy: { select: { id: true, name: true, role: true } } },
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
          operationType: lead.request.operationType,
          propertyType: lead.request.propertyType,
          provincia: lead.request.provincia,
          ciudad: lead.request.ciudad,
          sector: lead.request.sector,
        },
        agent: lead.agent.user,
        buyer: lead.request.buyer.user,
      },
      hasConversation: conversation !== null,
      messages: page.messages.map((m) => ({
        ...m,
        // Fecha del último cambio de la propiedad compartida, solo si fue
        // posterior al mensaje: lo que se enseña de ella es lo de hoy.
        propertyModifiedAfterShareAt:
          m.type === "PROPERTY_SHARE" &&
          m.propertyShare?.property &&
          m.propertyShare.property.updatedAt.getTime() > m.createdAt.getTime()
            ? m.propertyShare.property.updatedAt
            : null,
      })),
      olderCursor: page.olderCursor,
      refundMarker: {
        // La marca se dibuja antes de este mensaje, si está en la página.
        beforeMessageId: firstAfterRequestId,
        // Sin mensajes posteriores: va al final, solo en la última página.
        atEnd: conversation !== null && firstAfterRequestId === null && cursor === null,
        messagesAfterRequest,
      },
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
        select: { property: { select: { id: true, title: true, price: true, ciudad: true, updatedAt: true } } },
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
