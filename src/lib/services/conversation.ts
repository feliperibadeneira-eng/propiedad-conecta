import { prisma, type Db } from "@/lib/db";
import { logEvent } from "@/lib/services/analytics";
import { shareProperty } from "@/lib/services/propertyShares";
import { sharedTitlesForBuyerChat } from "@/lib/services/buyerSharedProperties";
import { buildPropertySnapshot, PROPERTY_SNAPSHOT_SELECT, snapshotForStorage } from "@/lib/propertySnapshot";
import {
  sendTextMessageSchema,
  sendPropertyShareMessageSchema,
} from "@/lib/validators/conversation";
import { detectPossibleContactInfo, type ContactDetectionType } from "@/lib/contactDetection";
import { buyerContactVisibleToAgent } from "@/lib/services/contactAccess";
import { maskedPersonName } from "@/lib/personName";
import { chatClosedReason, CHAT_CLOSED_TEXT, type ChatClosedReason } from "@/lib/chatStatus";
import type { LeadPurchaseStatus } from "@/generated/prisma/enums";

export class ConversationError extends Error {}

// Bloquea la fila del lead y comprueba que el chat siga abierto. Va DENTRO de la
// transacción que crea el mensaje, con el mismo bloqueo (FOR UPDATE) que usa
// requestRefund: si una devolución y un mensaje coinciden, se ordenan. O el
// mensaje entra antes de la devolución, o ve el lead ya en «devolución
// solicitada» y se rechaza. Nunca queda un mensaje escrito después de pedirla.
async function assertChatOpen(tx: Db, leadPurchaseId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ status: LeadPurchaseStatus }[]>`
    SELECT status FROM "LeadPurchase" WHERE id = ${leadPurchaseId} FOR UPDATE
  `;
  const status = rows[0]?.status;
  if (!status) {
    throw new ConversationError("Conversación no encontrada o no te pertenece.");
  }
  const closed = chatClosedReason(status);
  if (closed) throw new ConversationError(CHAT_CLOSED_TEXT[closed]);
}

// La copia de la propiedad (propertySnapshot) es para la revisión del
// administrador. Las partes no la necesitan, así que no sale en lo que se
// envía a su navegador.
const PARTY_OMIT = { propertySnapshot: true } as const;

// Solo BLOCK: WARN/REVIEW (teléfonos, secuencias sospechosas) se dejan
// pasar a propósito — colisionan demasiado con precios/fechas/códigos del
// dominio inmobiliario (ver contactDetection.ts) y hoy no existe ninguna
// cola de revisión donde mandar un caso ambiguo. Esto solo cierra el caso
// inequívoco: email/links para saltarse el desbloqueo pago del contacto.
const BLOCKED_CONTACT_TYPE_LABELS: Partial<Record<ContactDetectionType, string>> = {
  EMAIL: "un email",
  WHATSAPP_LINK: "un link de WhatsApp",
  SOCIAL_LINK: "un link de red social",
  GENERIC_URL: "un link",
};

function assertNoBlockedContactInfo(body: string): void {
  const match = detectPossibleContactInfo(body).find((m) => m.suggestedAction === "BLOCK");
  if (!match) return;
  const label = BLOCKED_CONTACT_TYPE_LABELS[match.type] ?? "un dato de contacto";
  throw new ConversationError(
    `No podés compartir ${label} por el chat — el contacto permanece protegido hasta que se desbloquee el lead.`,
  );
}

const SENDER_SELECT = { id: true, name: true, role: true } as const;

// De la propiedad compartida el chat solo necesita el título. El precio es un
// Decimal de Prisma, que no se puede enviar al navegador (los mensajes llegan a
// componentes de cliente y a las respuestas del sondeo), y la tarjeta completa
// ya la ven las dos partes en la lista de propiedades compartidas.
const CHAT_SHARED_PROPERTY_SELECT = { id: true, title: true } as const;

// ---------- Autorización ----------
//
// Mismo patrón que propertyShares.ts (listSharedPropertiesForAgent/Buyer):
// la Conversation se busca SIEMPRE a través de la relación real hacia
// LeadPurchase (nunca con una columna denormalizada), y una conversación
// que no pertenece al perfil autenticado lanza error en vez de devolver
// null — porque leadPurchaseId es, en este punto, un dato que el caller
// afirma poseer, no un id de detalle que la página ya resolvió.

export async function getConversationForAgent(
  agentProfileId: string,
  leadPurchaseId: string,
) {
  const conversation = await prisma.conversation.findFirst({
    where: { leadPurchaseId, leadPurchase: { agentId: agentProfileId } },
    include: { leadPurchase: { select: { status: true } } },
  });
  if (!conversation) {
    throw new ConversationError("Conversación no encontrada o no te pertenece.");
  }
  return conversation;
}

export async function getConversationForBuyer(
  buyerProfileId: string,
  leadPurchaseId: string,
) {
  const conversation = await prisma.conversation.findFirst({
    where: {
      leadPurchaseId,
      leadPurchase: { request: { buyerId: buyerProfileId } },
    },
    include: { leadPurchase: { select: { status: true } } },
  });
  if (!conversation) {
    throw new ConversationError("Conversación no encontrada o no te pertenece.");
  }
  return conversation;
}

// ---------- Rate limiting (PR #17, decisión 3) ----------
//
// Sin Redis ni infraestructura nueva: un count() de Postgres sobre el
// índice ya existente ConversationMessage(conversationId, createdAt).
// Límite por conversación y remitente (no global por usuario).
//
// Limitación conocida ante concurrencia: este chequeo no es atómico entre
// requests simultáneos del mismo remitente — dos envíos a la vez podrían
// ambos contar por debajo del límite antes de que cualquiera de los dos
// se inserte, permitiendo superarlo por un mensaje. Evitarlo del todo
// requeriría SERIALIZABLE o un advisory lock de Postgres, que es más
// infraestructura de la que se aprobó para este PR — se documenta como
// limitación aceptada, no se implementa.
const RATE_LIMIT_MAX_MESSAGES = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;

async function assertNotRateLimited(conversationId: string, senderUserId: string) {
  const since = new Date(Date.now() - RATE_LIMIT_WINDOW_MS);
  const recentCount = await prisma.conversationMessage.count({
    where: { conversationId, senderUserId, createdAt: { gte: since } },
  });
  if (recentCount >= RATE_LIMIT_MAX_MESSAGES) {
    throw new ConversationError(
      "Estás enviando mensajes demasiado rápido. Espera un momento e intenta de nuevo.",
    );
  }
}

// ---------- Paginación de mensajes (PR #17, decisión 4) ----------
//
// Keyset pagination estable por (createdAt, id) descendente — más
// recientes primero, con soporte para "cargar anteriores". Se usa un par
// (createdAt, id) y no solo un cursor de id porque el orden real es por
// fecha; el id solo desempata createdAt iguales. Usa el índice existente
// ConversationMessage(conversationId, createdAt) — no hace falta ninguno
// nuevo.
const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;

export type MessageCursor = { createdAt: Date; id: string };

async function listMessagesPage(
  conversationId: string,
  options: { cursor?: MessageCursor; limit?: number } = {},
) {
  const limit = Math.min(Math.max(options.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const cursor = options.cursor;

  const rows = await prisma.conversationMessage.findMany({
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
      sender: { select: SENDER_SELECT },
      propertyShare: { include: { property: { select: CHAT_SHARED_PROPERTY_SELECT } } },
    },
    omit: PARTY_OMIT,
  });

  const hasMore = rows.length > limit;
  const messages = hasMore ? rows.slice(0, limit) : rows;
  const last = messages[messages.length - 1];
  const nextCursor: MessageCursor | null = hasMore && last ? { createdAt: last.createdAt, id: last.id } : null;

  return { messages, nextCursor };
}

// El nombre que el agente lee sobre los mensajes del comprador: protegido
// («Luis M...») hasta que el comprador le revela su contacto, igual que en «Mis
// leads» (ver contactAccess.ts). Se hace aquí, en el servidor, para que el
// apellido no llegue al navegador del agente. Solo consulta si hay algún mensaje
// del comprador en lo que se va a entregar.
async function maskBuyerNameForAgent<M extends { sender: { name: string; role: string } }>(
  leadPurchaseId: string,
  messages: M[],
): Promise<M[]> {
  if (!messages.some((m) => m.sender.role === "BUYER")) return messages;
  const lead = await prisma.leadPurchase.findUnique({
    where: { id: leadPurchaseId },
    select: {
      purchasedAt: true,
      contactReveals: { where: { direction: "BUYER_TO_AGENT" }, select: { direction: true }, take: 1 },
      request: { select: { buyer: { select: { user: { select: { firstNames: true, lastNames: true } } } } } },
    },
  });
  if (!lead || buyerContactVisibleToAgent(lead.purchasedAt, lead.contactReveals)) return messages;
  const { firstNames, lastNames } = lead.request.buyer.user;
  return messages.map((m) =>
    m.sender.role === "BUYER"
      ? { ...m, sender: { ...m.sender, name: maskedPersonName({ fullName: m.sender.name, firstNames, lastNames }) } }
      : m,
  );
}

export async function listMessagesForAgent(
  agentProfileId: string,
  leadPurchaseId: string,
  options: { cursor?: MessageCursor; limit?: number } = {},
) {
  const conversation = await getConversationForAgent(agentProfileId, leadPurchaseId);
  const page = await listMessagesPage(conversation.id, options);
  return { ...page, messages: await maskBuyerNameForAgent(leadPurchaseId, page.messages) };
}

// Lo que el comprador lee en el chat de una propiedad compartida es el título de
// la versión compartida cuando el lead ya tiene una devolución solicitada: el
// agente no puede cambiarlo después. Sin devolución, el título actual.
async function withBuyerChatTitles<
  M extends { propertyShareId: string | null; propertyShare: { property: { title: string } | null } | null },
>(leadPurchaseId: string, messages: M[]): Promise<M[]> {
  const shareIds = [
    ...new Set(
      messages.filter((m) => m.propertyShare?.property && m.propertyShareId).map((m) => m.propertyShareId as string),
    ),
  ];
  const titles = await sharedTitlesForBuyerChat(leadPurchaseId, shareIds);
  if (!titles) return messages;
  return messages.map((m) => {
    const frozen = m.propertyShareId ? titles.get(m.propertyShareId) : undefined;
    if (frozen === undefined || !m.propertyShare?.property) return m;
    return { ...m, propertyShare: { ...m.propertyShare, property: { ...m.propertyShare.property, title: frozen } } };
  });
}

export async function listMessagesForBuyer(
  buyerProfileId: string,
  leadPurchaseId: string,
  options: { cursor?: MessageCursor; limit?: number } = {},
) {
  const conversation = await getConversationForBuyer(buyerProfileId, leadPurchaseId);
  const page = await listMessagesPage(conversation.id, options);
  return { ...page, messages: await withBuyerChatTitles(conversation.leadPurchaseId, page.messages) };
}

// ---------- Tiempo real: Fase 1 (polling) ----------
//
// Fetch incremental para el polling del panel abierto: "todo lo que llegó
// después de lo que ya tengo", ascendente, listo para anexar al final del
// historial sin dar vuelta nada — a diferencia de listMessagesPage (que
// pagina hacia atrás, descendente, para "cargar anteriores"). Mismo índice
// ConversationMessage(conversationId, createdAt), ninguno nuevo.
const POLL_MAX_MESSAGES = 50;

async function listMessagesAfter(conversationId: string, after: MessageCursor | null) {
  if (!after) return [];
  return prisma.conversationMessage.findMany({
    where: {
      conversationId,
      OR: [
        { createdAt: { gt: after.createdAt } },
        { createdAt: after.createdAt, id: { gt: after.id } },
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: POLL_MAX_MESSAGES,
    include: {
      sender: { select: SENDER_SELECT },
      propertyShare: { include: { property: { select: CHAT_SHARED_PROPERTY_SELECT } } },
    },
    omit: PARTY_OMIT,
  });
}

// Marca como leído todo lo que el OTRO participante envió y sigue sin leer
// — nunca los mensajes propios (excluidos por senderUserId != viewerUserId).
// Se llama tanto al abrir la conversación como en cada tick de polling
// mientras sigue abierta; es idempotente (where: readAt: null), así que
// llamarla sin nada nuevo que marcar es barato.
async function markConversationRead(conversationId: string, viewerUserId: string) {
  const { count } = await prisma.conversationMessage.updateMany({
    where: { conversationId, senderUserId: { not: viewerUserId }, readAt: null },
    data: { readAt: new Date() },
  });
  return count;
}

export type PollResult = {
  messages: Awaited<ReturnType<typeof listMessagesAfter>>;
  markedReadCount: number;
  // Si el chat está cerrado en este momento. Va en cada sondeo para que un panel
  // que ya estaba abierto cambie solo (por ejemplo cuando la otra parte pide una
  // devolución, o cuando se rechaza y el chat se vuelve a abrir).
  chatClosed: ChatClosedReason | null;
};

export async function pollMessagesForAgent(
  agentProfileId: string,
  agentUserId: string,
  leadPurchaseId: string,
  after: MessageCursor | null,
): Promise<PollResult> {
  const conversation = await getConversationForAgent(agentProfileId, leadPurchaseId);
  const [messages, markedReadCount] = await Promise.all([
    listMessagesAfter(conversation.id, after),
    markConversationRead(conversation.id, agentUserId),
  ]);
  return {
    messages: await maskBuyerNameForAgent(leadPurchaseId, messages),
    markedReadCount,
    chatClosed: chatClosedReason(conversation.leadPurchase.status),
  };
}

export async function pollMessagesForBuyer(
  buyerProfileId: string,
  buyerUserId: string,
  leadPurchaseId: string,
  after: MessageCursor | null,
): Promise<PollResult> {
  const conversation = await getConversationForBuyer(buyerProfileId, leadPurchaseId);
  const [messages, markedReadCount] = await Promise.all([
    listMessagesAfter(conversation.id, after),
    markConversationRead(conversation.id, buyerUserId),
  ]);
  return {
    messages: await withBuyerChatTitles(conversation.leadPurchaseId, messages),
    markedReadCount,
    chatClosed: chatClosedReason(conversation.leadPurchase.status),
  };
}

// ---------- Contadores de no leídos ----------
//
// Cuentan filas, nunca cargan los mensajes completos (requisito de
// rendimiento de la fase 1). Usan el índice ConversationMessage(readAt)
// agregado en esta misma fase.

// Fase 1.1 — corte de mensajes históricos para badges/contadores.
//
// La columna readAt se agregó con ALTER TABLE ... ADD COLUMN, así que todo
// mensaje preexistente a la migración quedó en NULL ("no leído" según la
// semántica actual) sin que nadie lo haya dejado realmente sin leer. En vez
// de un UPDATE masivo sobre ConversationMessage (reescribiría historial real
// y violaría "no marcar automáticamente mensajes históricos como leídos"),
// se usa un corte de fecha: solo cuenta como "no leído" lo que además sea
// posterior a este instante.
//
// Alcance deliberadamente acotado: SOLO se usa acá y en
// getUnreadCountsByLeadPurchaseForAgent/Buyer (conteos/badges). NO se toca
// markConversationRead, listMessagesAfter ni listMessagesPage — el chat
// (historial completo, polling, marcado de lectura real) funciona exacto
// igual que antes; un mensaje histórico genuinamente sin leer se marca
// leído de forma normal (markConversationRead ya es idempotente) la primera
// vez que su destinatario reabre esa conversación — este corte solo evita
// que aparezca como pendiente en un badge ANTES de que eso pase.
//
// IMPORTANTE — actualizar antes de cada despliegue a un entorno nuevo
// (producción incluida): debe ser el instante UTC en que la migración que
// agrega readAt se aplica ahí. Un valor desactualizado (muy en el pasado)
// vuelve a mostrar mensajes históricos reales como no leídos; uno muy en el
// futuro ocultaría mensajes genuinamente nuevos del badge. Esta fase solo
// lo fijó para el sandbox local (ver informe de la fase 1.1).
export const UNREAD_TRACKING_SINCE = new Date("2026-10-30T19:31:19.000Z");

export async function countUnreadMessagesForAgent(agentProfileId: string, agentUserId: string) {
  return prisma.conversationMessage.count({
    where: {
      readAt: null,
      createdAt: { gte: UNREAD_TRACKING_SINCE },
      senderUserId: { not: agentUserId },
      conversation: { leadPurchase: { agentId: agentProfileId } },
    },
  });
}

export async function countUnreadMessagesForBuyer(buyerProfileId: string, buyerUserId: string) {
  return prisma.conversationMessage.count({
    where: {
      readAt: null,
      createdAt: { gte: UNREAD_TRACKING_SINCE },
      senderUserId: { not: buyerUserId },
      conversation: { leadPurchase: { request: { buyerId: buyerProfileId } } },
    },
  });
}

// Para las listas (Mis leads / Agentes conectados): un conteo por fila,
// calculado una sola vez en el servidor por carga de página — no es
// polling por fila, ver auditoría/plan de la fase 1. Dos consultas chicas
// (agrupar, y resolver conversationId -> leadPurchaseId solo para las
// conversaciones que sí tienen algo sin leer), nunca una por fila.

export async function getUnreadCountsByLeadPurchaseForAgent(
  agentProfileId: string,
  agentUserId: string,
): Promise<Map<string, number>> {
  const grouped = await prisma.conversationMessage.groupBy({
    by: ["conversationId"],
    where: {
      readAt: null,
      createdAt: { gte: UNREAD_TRACKING_SINCE },
      senderUserId: { not: agentUserId },
      conversation: { leadPurchase: { agentId: agentProfileId } },
    },
    _count: { _all: true },
  });
  return mapGroupedCountsToLeadPurchaseId(grouped);
}

export async function getUnreadCountsByLeadPurchaseForBuyer(
  buyerProfileId: string,
  buyerUserId: string,
): Promise<Map<string, number>> {
  const grouped = await prisma.conversationMessage.groupBy({
    by: ["conversationId"],
    where: {
      readAt: null,
      createdAt: { gte: UNREAD_TRACKING_SINCE },
      senderUserId: { not: buyerUserId },
      conversation: { leadPurchase: { request: { buyerId: buyerProfileId } } },
    },
    _count: { _all: true },
  });
  return mapGroupedCountsToLeadPurchaseId(grouped);
}

async function mapGroupedCountsToLeadPurchaseId(
  grouped: { conversationId: string; _count: { _all: number } }[],
): Promise<Map<string, number>> {
  if (grouped.length === 0) return new Map();
  const conversations = await prisma.conversation.findMany({
    where: { id: { in: grouped.map((g) => g.conversationId) } },
    select: { id: true, leadPurchaseId: true },
  });
  const leadPurchaseIdByConversationId = new Map(conversations.map((c) => [c.id, c.leadPurchaseId]));
  const result = new Map<string, number>();
  for (const g of grouped) {
    const leadPurchaseId = leadPurchaseIdByConversationId.get(g.conversationId);
    if (leadPurchaseId) result.set(leadPurchaseId, g._count._all);
  }
  return result;
}

// ---------- Enviar mensajes ----------

// ---------- «Contactada» automática ----------
//
// El primer mensaje del agente en el chat (o compartir una propiedad con
// «Enviar», que también deja un mensaje) es lo que pasa el lead de «Comprada» a
// «Contactada». Ya no hay un botón «Contacté al lead»: la fecha `contactedAt` es la
// del primer mensaje y de ahí cuenta el plazo de la devolución «no respondió».
// Solo parte de «Comprada»: un segundo mensaje no mueve la fecha (no se puede
// reiniciar el plazo escribiendo otra vez) y un lead que ya avanzó (el
// comprador respondió, cita agendada, devuelto...) no retrocede. La condición
// va dentro del UPDATE, así que dos mensajes simultáneos no lo marcan dos veces.
// Va en la misma transacción que el mensaje: o quedan los dos o ninguno.
async function markContactedByFirstAgentMessage(
  tx: Db,
  params: { leadPurchaseId: string; agentProfileId: string; agentUserId: string; at: Date },
): Promise<void> {
  const purchase = await tx.leadPurchase.findUnique({
    where: { id: params.leadPurchaseId },
    select: { requestId: true },
  });
  if (!purchase) return;
  const cas = await tx.leadPurchase.updateMany({
    where: { id: params.leadPurchaseId, agentId: params.agentProfileId, status: "PURCHASED" },
    data: { status: "CONTACTED", contactedAt: params.at },
  });
  if (cas.count === 0) return;
  await tx.leadStatusHistory.create({
    data: {
      requestId: purchase.requestId,
      fromStatus: "PURCHASED",
      toStatus: "CONTACTED",
      reason: "Primer mensaje del agente",
      changedByUserId: params.agentUserId,
      leadPurchaseId: params.leadPurchaseId,
    },
  });
  await logEvent(
    "lead_contacted",
    {
      requestId: purchase.requestId,
      agentId: params.agentProfileId,
      metadata: { via: "first_message" },
    },
    tx,
  );
}

export async function sendTextMessageAsAgent(params: {
  agentUserId: string;
  agentProfileId: string;
  leadPurchaseId: string;
  body: string;
}) {
  const conversation = await getConversationForAgent(params.agentProfileId, params.leadPurchaseId);
  await assertNotRateLimited(conversation.id, params.agentUserId);
  const body = parseTextBody(params.body);

  return prisma.$transaction(async (tx) => {
    await assertChatOpen(tx, params.leadPurchaseId);
    const message = await tx.conversationMessage.create({
      data: {
        conversationId: conversation.id,
        senderUserId: params.agentUserId,
        type: "TEXT",
        body,
      },
      include: { sender: { select: SENDER_SELECT } },
      omit: PARTY_OMIT,
    });
    await markContactedByFirstAgentMessage(tx, {
      leadPurchaseId: params.leadPurchaseId,
      agentProfileId: params.agentProfileId,
      agentUserId: params.agentUserId,
      at: message.createdAt,
    });
    return message;
  });
}

export async function sendTextMessageAsBuyer(params: {
  buyerUserId: string;
  buyerProfileId: string;
  leadPurchaseId: string;
  body: string;
}) {
  const conversation = await getConversationForBuyer(params.buyerProfileId, params.leadPurchaseId);
  await assertNotRateLimited(conversation.id, params.buyerUserId);
  const body = parseTextBody(params.body);

  return prisma.$transaction(async (tx) => {
    await assertChatOpen(tx, params.leadPurchaseId);
    return tx.conversationMessage.create({
      data: {
        conversationId: conversation.id,
        senderUserId: params.buyerUserId,
        type: "TEXT",
        body,
      },
      include: { sender: { select: SENDER_SELECT } },
      omit: PARTY_OMIT,
    });
  });
}

function parseTextBody(raw: string): string {
  const parsed = sendTextMessageSchema.safeParse({ body: raw });
  if (!parsed.success) {
    throw new ConversationError(parsed.error.issues[0]?.message ?? "Mensaje inválido.");
  }
  assertNoBlockedContactInfo(parsed.data.body);
  return parsed.data.body;
}

// Solo el agente puede compartir propiedades (asimetría ya existente en
// todo el resto del sistema: Property/PropertyShare son del agente, igual
// que shareProperty() ya lo exige) — no hay equivalente para el comprador.
//
// Es el único camino para compartir una propiedad desde la aplicación. Todo
// ocurre en UNA transacción: el registro de «compartida», la copia de la
// propiedad y el mensaje del chat se guardan juntos o no se guarda nada. Así
// no puede quedar una propiedad «Compartida» sin mensaje ni copia, que es lo que
// el administrador necesita ver si hay una devolución.
//
// Es idempotente: si la propiedad ya estaba compartida con ese lead y su mensaje
// existe, devuelve ese mensaje en vez de crear otro (doble clic, reintento). La
// fila del lead se bloquea al empezar, con el mismo protocolo que purchase.ts,
// para que dos envíos simultáneos se ordenen y el segundo vea el del primero.
// Si hubiera un «compartida» sin mensaje (dato anterior a este cambio), el envío
// crea el mensaje que le faltaba.
export async function sendPropertyShareMessage(params: {
  agentUserId: string;
  agentProfileId: string;
  leadPurchaseId: string;
  propertyId: string;
  body?: string;
}) {
  const conversation = await getConversationForAgent(params.agentProfileId, params.leadPurchaseId);
  await assertNotRateLimited(conversation.id, params.agentUserId);

  const parsed = sendPropertyShareMessageSchema.safeParse({
    propertyId: params.propertyId,
    body: params.body,
  });
  if (!parsed.success) {
    throw new ConversationError(parsed.error.issues[0]?.message ?? "Datos inválidos.");
  }
  if (parsed.data.body) assertNoBlockedContactInfo(parsed.data.body);

  return prisma.$transaction(async (tx) => {
    // Bloquea la fila del lead (como antes) y, además, comprueba que el chat siga
    // abierto: con una devolución pendiente no se puede compartir una propiedad.
    await assertChatOpen(tx, params.leadPurchaseId);

    // PropertyShareError (propiedad ajena, inexistente o no DISPONIBLE) se propaga
    // sin envolver: ya describe exactamente lo que falló.
    const share = await shareProperty(
      params.agentProfileId,
      params.leadPurchaseId,
      parsed.data.propertyId,
      tx,
    );

    const include = {
      sender: { select: SENDER_SELECT },
      propertyShare: { include: { property: { select: CHAT_SHARED_PROPERTY_SELECT } } },
    } as const;

    if (share.alreadyShared) {
      const existing = await tx.conversationMessage.findFirst({
        where: { conversationId: conversation.id, type: "PROPERTY_SHARE", propertyShareId: share.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include,
        omit: PARTY_OMIT,
      });
      if (existing) return existing;
    }

    // Integridad: el mensaje guarda una copia de la propiedad tal como está en
    // este momento, porque el agente puede editarla después. La copia se lee y el
    // mensaje se crea en la misma transacción, así que lo guardado es exactamente
    // el estado que acompaña al mensaje. Se escribe una vez y nada la modifica.
    const property = await tx.property.findFirst({
      where: { id: parsed.data.propertyId, agentId: params.agentProfileId },
      select: PROPERTY_SNAPSHOT_SELECT,
    });
    const message = await tx.conversationMessage.create({
      data: {
        conversationId: conversation.id,
        senderUserId: params.agentUserId,
        type: "PROPERTY_SHARE",
        body: parsed.data.body || null,
        propertyShareId: share.id,
        // Si la propiedad ya no se encuentra (no debería pasar: acaba de validarse),
        // el mensaje se guarda igual, sin copia.
        ...(property
          ? { propertySnapshot: snapshotForStorage(buildPropertySnapshot(property, new Date())) }
          : {}),
      },
      include,
      omit: PARTY_OMIT,
    });
    await markContactedByFirstAgentMessage(tx, {
      leadPurchaseId: params.leadPurchaseId,
      agentProfileId: params.agentProfileId,
      agentUserId: params.agentUserId,
      at: message.createdAt,
    });
    return message;
  });
}
