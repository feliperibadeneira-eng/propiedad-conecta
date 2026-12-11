import { prisma, type Db } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import type {
  ContactMethod,
  ContactRevealDirection,
  ContactRevealPath,
  LeadPurchaseStatus,
  RefundRequestCategory,
} from "@/generated/prisma/enums";
import { notify } from "@/lib/services/notifications";
import { logEvent } from "@/lib/services/analytics";
import { logAudit } from "@/lib/services/audit";
import { getUnlockCost } from "@/lib/services/credits";
import {
  BUYER_CONTACT_NOTICE_VERSION,
  CONTACT_REQUEST_RETRY_HOURS,
  buyerContactMethods,
  buyerContactRevealRequired,
  contactRequestRetryAt,
} from "@/lib/services/contactAccess";
import {
  recomputeRequestStatus,
  recordStatusChange,
} from "@/lib/services/requests";
import {
  refundReasonSchema,
  refundEvidenceSchema,
  decisionReasonSchema,
  refundAuditNotesSchema,
} from "@/lib/validators/refund";
import {
  OCCUPYING_STATUSES,
  MODIFIABLE_BY_LEGACY_ACTIONS,
  REACTIVATION_ELIGIBLE_STATUSES,
} from "@/lib/services/constants";
import { refundBlock, refundBlockMessage } from "@/lib/refundEligibility";
import { maskedPersonName } from "@/lib/personName";
import {
  getReactivationHours,
  getRefundEligibleHours,
  getContactProtectionHours,
} from "@/lib/settings";

export class PurchaseError extends Error {}

// El nombre del comprador tal como lo ve el agente que acaba de comprar su lead:
// nombres e inicial del apellido, porque todavía no tiene su contacto.
function buyerNameForAgent(request: {
  contactName: string;
  buyer: { user: { firstNames: string | null; lastNames: string | null } };
}): string {
  return maskedPersonName({
    fullName: request.contactName,
    firstNames: request.buyer.user.firstNames,
    lastNames: request.buyer.user.lastNames,
  });
}

// ---------- Protección de contacto (ventana tras la compra) ----------
//
// Reglas fundamentales únicamente: este módulo todavía no las usa para
// bloquear nada (eso es el PR que implementa el control de acceso real).
// Aquí solo se calcula y persiste protectedUntil al momento de comprar, y
// se deja lista la función que una capa de lectura futura usará para
// decidir si el teléfono/WhatsApp/email del comprador se puede mostrar.

// protectedUntil se calcula una sola vez, con el valor de configuración
// vigente en el momento de la compra — nunca se recalcula después, para
// que cambiar la configuración no altere compras ya hechas.
export function computeContactProtectionDeadline(
  revealedAt: Date,
  protectionHours: number,
): Date {
  return new Date(revealedAt.getTime() + protectionHours * 60 * 60 * 1000);
}

// consentReleasedAt no tiene columna todavía (no existe ninguna acción que
// lo pueda establecer en este PR) — el parámetro ya está en la firma para
// que ese PR futuro solo necesite agregar la columna y empezar a pasarla,
// sin tocar esta función.
export function isContactAccessible(
  exchange: { protectedUntil: Date | null; consentReleasedAt?: Date | null },
  now: Date = new Date(),
): boolean {
  if (exchange.protectedUntil === null) return true; // compra anterior a esta función, o protección desactivada
  if (exchange.consentReleasedAt) return true;
  return now >= exchange.protectedUntil;
}

// ---------- Protección bilateral de contacto: revelación (Camino A/B) ----------
//
// Protocolo de concurrencia uniforme para las 8 funciones nuevas: la
// primera operación de cada transacción es un SELECT ... FOR UPDATE sobre
// LeadPurchase (nunca sobre ninguna otra fila primero) — así todas
// comparten el mismo orden de bloqueo y no pueden deadlockear entre sí.
// Las condiciones de autorización/estado se reevalúan sobre lo que ese
// SELECT devuelve, nunca sobre una lectura previa fuera de la transacción.

type LockedLeadPurchase = {
  id: string;
  requestId: string;
  agentId: string;
  status: LeadPurchaseStatus;
  contactedAt: Date | null;
  externalContactRevealedAt: Date | null;
};

async function lockLeadPurchaseForAgent(
  tx: Prisma.TransactionClient,
  leadPurchaseId: string,
  agentProfileId: string,
): Promise<LockedLeadPurchase> {
  const rows = await tx.$queryRaw<LockedLeadPurchase[]>`
    SELECT id, "requestId", "agentId", status, "contactedAt", "externalContactRevealedAt"
    FROM "LeadPurchase" WHERE id = ${leadPurchaseId} FOR UPDATE
  `;
  const lp = rows[0];
  if (!lp || lp.agentId !== agentProfileId) {
    throw new PurchaseError("No autorizado.");
  }
  return lp;
}

type LockedLeadPurchaseForBuyer = LockedLeadPurchase & { buyerId: string };

async function lockLeadPurchaseForBuyer(
  tx: Prisma.TransactionClient,
  leadPurchaseId: string,
  buyerProfileId: string,
): Promise<LockedLeadPurchaseForBuyer> {
  const rows = await tx.$queryRaw<LockedLeadPurchaseForBuyer[]>`
    SELECT lp.id, lp."requestId", lp."agentId", lp.status, lp."contactedAt",
           lp."externalContactRevealedAt", pr."buyerId"
    FROM "LeadPurchase" lp JOIN "PropertyRequest" pr ON pr.id = lp."requestId"
    WHERE lp.id = ${leadPurchaseId} FOR UPDATE OF lp
  `;
  const lp = rows[0];
  if (!lp || lp.buyerId !== buyerProfileId) {
    throw new PurchaseError("No autorizado.");
  }
  return lp;
}

// Idempotente frente a doble clic / varias pestañas: el índice único
// [leadPurchaseId, direction, method] es la garantía real. Usa `createMany`
// con `skipDuplicates: true` (ON CONFLICT DO NOTHING) en vez de `create` +
// catch de P2002 (Etapa 2.1): un error de unicidad capturado dentro de una
// transacción, sin SAVEPOINT, deja esa transacción "abortada" en Postgres
// — cualquier statement posterior (incluidos logAudit/recordStatusChange
// con `tx`, o la siguiente fila de este mismo loop) fallaría con 25P02
// aunque el catch nunca lo deje ver. skipDuplicates nunca lanza, así que
// nunca aborta nada.
async function createRevealEvents(
  tx: Prisma.TransactionClient,
  data: {
    leadPurchaseId: string;
    direction: ContactRevealDirection;
    method: ContactMethod;
    path: ContactRevealPath;
    initiatedByUserId: string;
    authorizedByUserId: string;
    revealedByUserId: string;
    contactReleaseRequestId?: string | null;
    noticeVersion: string;
  }[],
): Promise<number> {
  if (data.length === 0) return 0;
  const result = await tx.contactRevealEvent.createMany({ data, skipDuplicates: true });
  return result.count;
}

// Camino A: el agente revela uno o más de sus propios métodos, en
// cualquier momento, sin plazo ni mensaje previo — la única condición es
// que no haya una devolución pendiente (ver especificación, decisión 2).
export async function revealOwnContact(params: {
  agentProfileId: string;
  agentUserId: string;
  leadPurchaseId: string;
  methods: ContactMethod[];
  noticeVersion: string;
}) {
  if (params.methods.length === 0) {
    throw new PurchaseError("Elige al menos un medio para compartir.");
  }
  return prisma.$transaction(async (tx) => {
    const lp = await lockLeadPurchaseForAgent(tx, params.leadPurchaseId, params.agentProfileId);
    if (lp.status === "REFUND_REQUESTED") {
      throw new PurchaseError("No se puede revelar contacto mientras hay una devolución pendiente.");
    }

    const agentUser = await tx.user.findUniqueOrThrow({
      where: { id: params.agentUserId },
      select: { phone: true },
    });
    const agentProfile = await tx.agentProfile.findUniqueOrThrow({
      where: { id: params.agentProfileId },
      select: { whatsapp: true },
    });
    for (const method of params.methods) {
      if (method === "PHONE" && !agentUser.phone) {
        throw new PurchaseError("No tienes un teléfono registrado para compartir.");
      }
      if (method === "WHATSAPP" && !agentProfile.whatsapp) {
        throw new PurchaseError("No tienes un WhatsApp registrado para compartir.");
      }
    }

    const createdCount = await createRevealEvents(
      tx,
      params.methods.map((method) => ({
        leadPurchaseId: params.leadPurchaseId,
        direction: "AGENT_TO_BUYER" as const,
        method,
        path: "AGENT_INITIATED" as const,
        initiatedByUserId: params.agentUserId,
        authorizedByUserId: params.agentUserId,
        revealedByUserId: params.agentUserId,
        noticeVersion: params.noticeVersion,
      })),
    );
    const anyCreated = createdCount > 0;
    if (anyCreated && lp.externalContactRevealedAt === null) {
      await tx.leadPurchase.update({
        where: { id: params.leadPurchaseId },
        data: { externalContactRevealedAt: new Date() },
      });
    }

    // logAudit ahora acepta `tx` (Etapa 2.1): queda DENTRO de la misma
    // transacción que el reveal, reutilizando su conexión — nunca compite
    // por una segunda conexión del pool mientras `tx` sostiene el FOR
    // UPDATE (esa competencia, con el cliente prisma global, era la causa
    // del autobloqueo encontrado en la Etapa 2). Esto además restaura la
    // atomicidad: si logAudit falla, el reveal también hace rollback.
    await logAudit(
      {
        userId: params.agentUserId,
        action: "CONTACT_REVEALED_AGENT_INITIATED",
        entityType: "LeadPurchase",
        entityId: params.leadPurchaseId,
        metadata: { methods: params.methods },
      },
      tx,
    );
  });
}

// El agente pide ver el contacto del comprador (teléfono y, si lo indicó,
// correo). Queda registrado con fecha y hora, y es idempotente.
//
// A propósito NO fija externalContactRevealedAt: por ahora ver el contacto no
// cambia las devoluciones. Bloquear las devoluciones ordinarias tras revelar
// queda para la activación de las reglas nuevas (junto con las apelaciones).
// Las compras anteriores a BUYER_CONTACT_REVEAL_FROM ya muestran el contacto y
// no registran nada.
export async function revealBuyerContact(params: {
  agentProfileId: string;
  agentUserId: string;
  leadPurchaseId: string;
}): Promise<{ revealed: boolean }> {
  return prisma.$transaction(async (tx) => {
    const lp = await lockLeadPurchaseForAgent(tx, params.leadPurchaseId, params.agentProfileId);
    const detail = await tx.leadPurchase.findUniqueOrThrow({
      where: { id: params.leadPurchaseId },
      select: {
        purchasedAt: true,
        request: { select: { contactEmail: true } },
        contactReveals: { where: { direction: "BUYER_TO_AGENT" }, select: { id: true } },
      },
    });
    if (!buyerContactRevealRequired(detail.purchasedAt)) return { revealed: false };
    if (detail.contactReveals.length > 0) return { revealed: false };
    if (!MODIFIABLE_BY_LEGACY_ACTIONS.includes(lp.status)) {
      throw new PurchaseError("No se puede ver el contacto en el estado actual de este lead.");
    }

    const methods = buyerContactMethods(detail.request);
    const createdCount = await createRevealEvents(
      tx,
      methods.map((method) => ({
        leadPurchaseId: params.leadPurchaseId,
        direction: "BUYER_TO_AGENT" as const,
        method,
        path: "AGENT_INITIATED" as const,
        initiatedByUserId: params.agentUserId,
        authorizedByUserId: params.agentUserId,
        revealedByUserId: params.agentUserId,
        noticeVersion: BUYER_CONTACT_NOTICE_VERSION,
      })),
    );
    if (createdCount > 0) {
      await logAudit(
        {
          userId: params.agentUserId,
          action: "BUYER_CONTACT_REVEALED",
          entityType: "LeadPurchase",
          entityId: params.leadPurchaseId,
          metadata: { methods, noticeVersion: BUYER_CONTACT_NOTICE_VERSION },
        },
        tx,
      );
    }
    return { revealed: createdCount > 0 };
  });
}

// Camino B, paso 1: el comprador pide compartir contacto externo. Al
// pedirlo ya autoriza compartir todo lo que puso en su solicitud (ver
// texto de aviso aprobado) — no revela nada todavía, solo crea la
// solicitud pendiente. Máximo una PENDING por lead, garantizado por el
// índice único parcial además de este lock.
//
// Es la ÚNICA vía por la que el comprador llega al teléfono/WhatsApp/correo del
// agente (ver buyerAgentContactView en contactAccess.ts). Por eso:
//  - el lead debe seguir activo (no vale en «Devuelto», «Liberado», ni con una
//    devolución pendiente: ahí el agente no podría aprobar);
//  - no se vuelve a pedir si el agente ya compartió su contacto;
//  - tras un rechazo hay que esperar CONTACT_REQUEST_RETRY_HOURS horas.
export async function requestContactRelease(params: {
  buyerProfileId: string;
  buyerUserId: string;
  leadPurchaseId: string;
  noticeVersion: string;
}) {
  const request = await prisma.$transaction(async (tx) => {
    const lp = await lockLeadPurchaseForBuyer(tx, params.leadPurchaseId, params.buyerProfileId);
    if (!MODIFIABLE_BY_LEGACY_ACTIONS.includes(lp.status)) {
      throw new PurchaseError("No puedes pedir el contacto en el estado actual de este lead.");
    }

    const alreadyShared = await tx.contactRevealEvent.findFirst({
      where: { leadPurchaseId: params.leadPurchaseId, direction: "AGENT_TO_BUYER" },
      select: { id: true },
    });
    if (alreadyShared) {
      throw new PurchaseError("Este agente ya compartió su contacto contigo.");
    }

    const existingPending = await tx.contactReleaseRequest.findFirst({
      where: { leadPurchaseId: params.leadPurchaseId, status: "PENDING" },
      select: { id: true },
    });
    if (existingPending) {
      throw new PurchaseError("Ya hay una solicitud de contacto pendiente para este lead.");
    }

    const lastRejected = await tx.contactReleaseRequest.findFirst({
      where: { leadPurchaseId: params.leadPurchaseId, status: "REJECTED" },
      orderBy: { decidedAt: "desc" },
      select: { decidedAt: true },
    });
    if (lastRejected?.decidedAt && contactRequestRetryAt(lastRejected.decidedAt).getTime() > Date.now()) {
      throw new PurchaseError(
        `El agente no aceptó compartir su contacto. Podrás volver a pedirlo pasadas ${CONTACT_REQUEST_RETRY_HOURS} horas.`,
      );
    }

    let created;
    try {
      created = await tx.contactReleaseRequest.create({
        data: {
          leadPurchaseId: params.leadPurchaseId,
          requestedByUserId: params.buyerUserId,
          noticeVersion: params.noticeVersion,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new PurchaseError("Ya hay una solicitud de contacto pendiente para este lead.");
      }
      throw e;
    }
    await logAudit(
      {
        userId: params.buyerUserId,
        action: "CONTACT_RELEASE_REQUESTED",
        entityType: "ContactReleaseRequest",
        entityId: created.id,
        metadata: { leadPurchaseId: params.leadPurchaseId },
      },
      tx,
    );
    return created;
  });

  // Aviso guardado para el agente (fuera de la transacción: notify usa su propia
  // conexión). Hoy ninguna pantalla lista notificaciones; sirve de base para el
  // correo y la campanita. El agente se entera por «Mis leads».
  const lp = await prisma.leadPurchase.findUnique({
    where: { id: params.leadPurchaseId },
    select: {
      agent: { select: { userId: true } },
      request: {
        select: {
          contactName: true,
          buyer: { select: { user: { select: { firstNames: true, lastNames: true } } } },
        },
      },
    },
  });
  if (lp) {
    await notify(
      lp.agent.userId,
      "contact_release_requested",
      "Un comprador pidió tu contacto externo",
      `${buyerNameForAgent(lp.request)} quiere hablar contigo fuera de la plataforma. Apruébalo o recházalo en «Mis leads».`,
      { leadPurchaseId: params.leadPurchaseId, contactReleaseRequestId: request.id },
    );
  }
  return request;
}

// Camino B, paso 2a: el agente aprueba — elige cuáles de sus PROPIOS
// métodos revela (mismo criterio de autodeterminación que el Camino A); los
// del comprador se revelan todos los que haya puesto en su solicitud, sin
// selección adicional, porque pedir el intercambio ya fue su autorización.
export async function approveContactReleaseRequest(params: {
  agentProfileId: string;
  agentUserId: string;
  contactReleaseRequestId: string;
  methods: ContactMethod[];
  approvalNoticeVersion: string;
}) {
  if (params.methods.length === 0) {
    throw new PurchaseError("Elige al menos un medio tuyo para compartir.");
  }
  const outcome = await prisma.$transaction(async (tx) => {
    const request = await tx.contactReleaseRequest.findUnique({
      where: { id: params.contactReleaseRequestId },
      select: { id: true, leadPurchaseId: true, requestedByUserId: true },
    });
    if (!request) throw new PurchaseError("Solicitud no encontrada.");

    const lp = await lockLeadPurchaseForAgent(tx, request.leadPurchaseId, params.agentProfileId);
    if (lp.status === "REFUND_REQUESTED") {
      throw new PurchaseError("No se puede aprobar mientras hay una devolución pendiente.");
    }
    if (!MODIFIABLE_BY_LEGACY_ACTIONS.includes(lp.status)) {
      throw new PurchaseError("No se puede aprobar en el estado actual de este lead.");
    }

    const agentUser = await tx.user.findUniqueOrThrow({
      where: { id: params.agentUserId },
      select: { phone: true },
    });
    const agentProfile = await tx.agentProfile.findUniqueOrThrow({
      where: { id: params.agentProfileId },
      select: { whatsapp: true },
    });
    for (const method of params.methods) {
      if (method === "PHONE" && !agentUser.phone) {
        throw new PurchaseError("No tienes un teléfono registrado para compartir.");
      }
      if (method === "WHATSAPP" && !agentProfile.whatsapp) {
        throw new PurchaseError("No tienes un WhatsApp registrado para compartir.");
      }
    }

    const cas = await tx.contactReleaseRequest.updateMany({
      where: { id: params.contactReleaseRequestId, status: "PENDING" },
      data: {
        status: "APPROVED",
        decidedByUserId: params.agentUserId,
        decidedAt: new Date(),
        approvalNoticeVersion: params.approvalNoticeVersion,
      },
    });
    if (cas.count === 0) throw new PurchaseError("Esta solicitud ya fue procesada.");

    // El comprador ya autorizó compartir todo lo que puso en su solicitud
    // al pedir el intercambio (ver texto de aviso de Camino B) — no hay un
    // WhatsApp distinto del teléfono para el comprador en PropertyRequest.
    const buyerData = await tx.leadPurchase.findUniqueOrThrow({
      where: { id: request.leadPurchaseId },
      select: { request: { select: { contactEmail: true } } },
    });
    const buyerMethods: ContactMethod[] = ["PHONE"];
    if (buyerData.request.contactEmail) buyerMethods.push("EMAIL");

    // Un solo createMany (skipDuplicates) para ambas direcciones — ver el
    // comentario de createRevealEvents: evita que un duplicado en la
    // primera fila aborte la transacción antes de llegar a las demás.
    const createdCount = await createRevealEvents(tx, [
      ...params.methods.map((method) => ({
        leadPurchaseId: request.leadPurchaseId,
        direction: "AGENT_TO_BUYER" as const,
        method,
        path: "BUYER_REQUEST_APPROVED" as const,
        initiatedByUserId: request.requestedByUserId,
        authorizedByUserId: params.agentUserId,
        revealedByUserId: params.agentUserId,
        contactReleaseRequestId: request.id,
        noticeVersion: params.approvalNoticeVersion,
      })),
      ...buyerMethods.map((method) => ({
        leadPurchaseId: request.leadPurchaseId,
        direction: "BUYER_TO_AGENT" as const,
        method,
        path: "BUYER_REQUEST_APPROVED" as const,
        initiatedByUserId: request.requestedByUserId,
        authorizedByUserId: params.agentUserId,
        revealedByUserId: params.agentUserId,
        contactReleaseRequestId: request.id,
        noticeVersion: params.approvalNoticeVersion,
      })),
    ]);
    const anyCreated = createdCount > 0;

    if (anyCreated && lp.externalContactRevealedAt === null) {
      await tx.leadPurchase.update({
        where: { id: request.leadPurchaseId },
        data: { externalContactRevealedAt: new Date() },
      });
    }

    // Ver el comentario equivalente en revealOwnContact: logAudit queda
    // DENTRO de tx (acepta tx desde la Etapa 2.1), nunca después del commit.
    await logAudit(
      {
        userId: params.agentUserId,
        action: "CONTACT_RELEASE_APPROVED",
        entityType: "ContactReleaseRequest",
        entityId: request.id,
        metadata: { leadPurchaseId: request.leadPurchaseId, methods: params.methods },
      },
      tx,
    );
    return { leadPurchaseId: request.leadPurchaseId, buyerUserId: request.requestedByUserId };
  });

  // Aviso guardado para el comprador (fuera de la transacción).
  const agent = await prisma.user.findUnique({
    where: { id: params.agentUserId },
    select: { name: true },
  });
  await notify(
    outcome.buyerUserId,
    "contact_release_approved",
    "El agente compartió su contacto",
    `${agent?.name ?? "El agente"} aceptó tu solicitud. Ya puedes contactarlo por los medios que compartió.`,
    { leadPurchaseId: outcome.leadPurchaseId },
  );
}

export async function rejectContactReleaseRequest(params: {
  agentProfileId: string;
  agentUserId: string;
  contactReleaseRequestId: string;
}) {
  const outcome = await prisma.$transaction(async (tx) => {
    const request = await tx.contactReleaseRequest.findUnique({
      where: { id: params.contactReleaseRequestId },
      select: { leadPurchaseId: true, requestedByUserId: true },
    });
    if (!request) throw new PurchaseError("Solicitud no encontrada.");
    await lockLeadPurchaseForAgent(tx, request.leadPurchaseId, params.agentProfileId);

    const cas = await tx.contactReleaseRequest.updateMany({
      where: { id: params.contactReleaseRequestId, status: "PENDING" },
      data: { status: "REJECTED", decidedByUserId: params.agentUserId, decidedAt: new Date() },
    });
    if (cas.count === 0) throw new PurchaseError("Esta solicitud ya fue procesada.");
    await logAudit(
      {
        userId: params.agentUserId,
        action: "CONTACT_RELEASE_REJECTED",
        entityType: "ContactReleaseRequest",
        entityId: params.contactReleaseRequestId,
        metadata: { leadPurchaseId: request.leadPurchaseId },
      },
      tx,
    );
    return { leadPurchaseId: request.leadPurchaseId, buyerUserId: request.requestedByUserId };
  });

  await notify(
    outcome.buyerUserId,
    "contact_release_rejected",
    "El agente no compartió su contacto",
    `Por ahora el agente prefirió seguir por el chat. Podrás volver a pedirlo pasadas ${CONTACT_REQUEST_RETRY_HOURS} horas.`,
    { leadPurchaseId: outcome.leadPurchaseId },
  );
}

export async function cancelContactReleaseRequest(params: {
  buyerProfileId: string;
  buyerUserId: string;
  contactReleaseRequestId: string;
}) {
  return prisma.$transaction(async (tx) => {
    const request = await tx.contactReleaseRequest.findUnique({
      where: { id: params.contactReleaseRequestId },
      select: { leadPurchaseId: true, requestedByUserId: true },
    });
    if (!request || request.requestedByUserId !== params.buyerUserId) {
      throw new PurchaseError("No autorizado.");
    }
    await lockLeadPurchaseForBuyer(tx, request.leadPurchaseId, params.buyerProfileId);

    const cas = await tx.contactReleaseRequest.updateMany({
      where: {
        id: params.contactReleaseRequestId,
        status: "PENDING",
        requestedByUserId: params.buyerUserId,
      },
      data: { status: "CANCELLED", decidedAt: new Date() },
    });
    if (cas.count === 0) throw new PurchaseError("Esta solicitud ya fue procesada.");
  });
}

// Lectura de solo lectura: el conjunto de métodos efectivamente
// autorizados en una dirección — nunca se infiere de qué campos tiene
// no-nulos el perfil, solo de los eventos ya persistidos. La capa de
// presentación (fuera de esta etapa) debe usar esto para decidir qué
// mostrar, campo por campo, nunca serializando el perfil completo.
export async function getRevealedContactMethods(
  leadPurchaseId: string,
  direction: ContactRevealDirection,
): Promise<ContactMethod[]> {
  const events = await prisma.contactRevealEvent.findMany({
    where: { leadPurchaseId, direction },
    select: { method: true },
  });
  return events.map((e) => e.method);
}

// Reglas 2,3,4,5,8: valida que este agente puede comprar este lead. Acepta
// un cliente de transacción opcional para poder re-validar en frío dentro
// de la misma transacción atómica que hace el cobro (defensa en
// profundidad: nada de esto se confía desde el cliente).
async function assertPurchasable(
  db: Db,
  requestId: string,
  agentProfileId: string,
) {
  const request = await db.propertyRequest.findUnique({
    where: { id: requestId },
    include: { purchases: true, buyer: true },
  });
  if (!request) throw new PurchaseError("La solicitud no existe.");
  if (request.status === "CERRADA") {
    throw new PurchaseError("Esta solicitud ya está cerrada.");
  }
  if (request.status === "PAUSADA") {
    throw new PurchaseError("Esta solicitud está pausada.");
  }

  // Regla 3: un agente no puede comprar su propia solicitud (mismo User
  // detrás de ambos perfiles, si alguna vez usa la plataforma con los dos
  // roles y el mismo email).
  const agentProfile = await db.agentProfile.findUnique({
    where: { id: agentProfileId },
    select: { userId: true },
  });
  if (!agentProfile) throw new PurchaseError("Perfil de agente no encontrado.");
  if (request.buyer.userId === agentProfile.userId) {
    throw new PurchaseError("No puedes comprar el contacto de tu propia solicitud.");
  }

  const alreadyBought = request.purchases.some(
    (p) => p.agentId === agentProfileId,
  );
  if (alreadyBought) {
    throw new PurchaseError("Ya compraste el contacto de esta solicitud.");
  }
  const occupied = request.purchases.filter((p) =>
    OCCUPYING_STATUSES.includes(p.status),
  ).length;
  if (occupied >= request.maxAgents) {
    throw new PurchaseError(
      "Esta solicitud ya alcanzó el máximo de agentes permitido.",
    );
  }
  return request;
}

// Si se pasa un propertyId, debe existir y pertenecer a este agente — sin
// importar su status (DISPONIBLE/PAUSADA/CERRADA): la atribución es un
// hecho histórico de "con qué propiedad se iba a contactar en este
// momento", no una referencia que deba seguir vigente (ver el informe de
// PR #14). A propósito NO se filtra por status acá.
//
// Si el propertyId es inválido o pertenece a otro agente, se rechaza TODO
// el desbloqueo (nunca se degrada a null en silencio) — un valor inválido
// representa un problema de autorización, navegación o manipulación del
// parámetro, y la atribución debe ser confiable o no existir.
async function assertPropertyOwnership(
  db: Db,
  propertyId: string,
  agentProfileId: string,
) {
  const property = await db.property.findFirst({
    where: { id: propertyId, agentId: agentProfileId },
    select: { id: true },
  });
  if (!property) {
    throw new PurchaseError("La propiedad de origen no existe o no te pertenece.");
  }
}

// El backend es la única fuente de verdad sobre si un pago se confirmó
// (regla 6/7 y sección 17): esta función solo se llama desde el webhook de
// Stripe (o, en modo demo, desde el simulador de pago del propio backend).
// Es idempotente: si el LeadPurchase ya existe, no hace nada más.
export async function confirmPaymentById(paymentId: string) {
  // Fuera de la transacción a propósito: es una lectura async a la base de
  // datos, igual que getReactivationHours/getRefundEligibleHours en el resto
  // de este archivo — nunca se llama a prisma.* dentro de un $transaction.
  const protectionHours = await getContactProtectionHours();
  return prisma.$transaction(async (tx) => {
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      include: { leadPurchase: true, request: { include: { buyer: { include: { user: true } } } }, agent: { include: { user: true } } },
    });
    if (!payment) throw new PurchaseError("Pago no encontrado.");
    if (payment.leadPurchase) return payment.leadPurchase; // ya procesado

    // Re-chequear cupos dentro de la transacción (dos agentes podrían haber
    // iniciado el checkout casi al mismo tiempo). Si ya no hay cupo, se
    // lanza un error y se rompe fuera de la transacción (más abajo) para
    // marcar el pago como REFUNDED — un throw aquí adentro haría rollback
    // de cualquier update que intentemos en esta misma transacción.
    const activePurchases = await tx.leadPurchase.findMany({
      where: { requestId: payment.requestId },
    });
    const occupied = activePurchases.filter((p) =>
      OCCUPYING_STATUSES.includes(p.status),
    ).length;
    if (occupied >= payment.request.maxAgents) {
      throw new PurchaseError(
        "El lead alcanzó su máximo de agentes justo antes de confirmarse este pago; debe reembolsarse.",
      );
    }

    if (payment.status !== "SUCCEEDED") {
      await tx.payment.update({
        where: { id: paymentId },
        data: { status: "SUCCEEDED", confirmedAt: new Date() },
      });
    }

    const leadPurchase = await tx.leadPurchase.create({
      data: {
        requestId: payment.requestId,
        agentId: payment.agentId,
        paymentId: payment.id,
        pricePaid: payment.amount,
        creditsUsed: 1,
        status: "PURCHASED",
      },
    });

    await tx.contactExchange.create({
      data: {
        requestId: payment.requestId,
        leadPurchaseId: leadPurchase.id,
        buyerId: payment.request.buyer.userId,
        agentId: payment.agent.userId,
        protectedUntil: computeContactProtectionDeadline(
          new Date(),
          protectionHours,
        ),
      },
    });

    await tx.leadStatusHistory.create({
      data: {
        requestId: payment.requestId,
        leadPurchaseId: leadPurchase.id,
        fromStatus: "AVAILABLE",
        toStatus: "PURCHASED",
      },
    });

    return leadPurchase;
  }).catch(async (err) => {
    if (err instanceof PurchaseError) {
      // La transacción hizo rollback: el pago sigue como estaba antes
      // (PENDING). Lo marcamos REFUNDED por fuera para que quede visible
      // en /admin/pagos que este cobro debe devolverse manualmente.
      await prisma.payment
        .update({ where: { id: paymentId }, data: { status: "REFUNDED" } })
        .catch(() => {});
    }
    throw err;
  }).then(async (leadPurchase) => {
    // Efectos secundarios fuera de la transacción principal.
    const full = await prisma.leadPurchase.findUniqueOrThrow({
      where: { id: leadPurchase.id },
      include: {
        request: { include: { buyer: { include: { user: true } } } },
        agent: { include: { user: true } },
      },
    });

    await recomputeRequestStatus(full.requestId);

    await notify(
      full.request.buyer.userId,
      "lead_purchased_buyer",
      "Un agente desbloqueó tu solicitud",
      `${full.agent.user.name} desbloqueó tu solicitud y ahora tienes sus datos de contacto.`,
    );
    await notify(
      full.agent.userId,
      "lead_purchased_agent",
      "Compraste un lead",
      `Compraste el lead de ${buyerNameForAgent(full.request)}. Ya puedes escribirle por el chat.`,
    );
    await logEvent("lead_purchased", {
      requestId: full.requestId,
      agentId: full.agentId,
    });
    await logEvent("contact_revealed", {
      requestId: full.requestId,
      agentId: full.agentId,
    });
    await logAudit({
      userId: full.agent.userId,
      action: "LEAD_PURCHASED",
      entityType: "LeadPurchase",
      entityId: full.id,
    });

    return full;
  });
}

// Sistema de créditos (sección 6): reemplaza el pago con Stripe como forma
// de desbloquear un lead. El costo depende del tipo de operación (10
// créditos comprar / 2 alquilar). Todo el flujo — validar disponibilidad,
// validar y descontar créditos, crear el desbloqueo, registrar el
// movimiento en el ledger — ocurre dentro de UNA sola transacción atómica,
// para que no puedan existir cobros dobles ni desbloqueos a medias.
export async function purchaseWithCredits(params: {
  agentUserId: string;
  agentProfileId: string;
  requestId: string;
  // Propiedad desde la que se originó este desbloqueo (opcional — ver
  // assertPropertyOwnership). Nunca participa en el costo del unlock.
  propertyId?: string;
  // El costo que el agente VIO en pantalla (opcional). El administrador puede
  // cambiarlo: si ya no coincide, no se cobra otra cantidad sin avisar.
  expectedCost?: number;
}) {
  // Fuera de la transacción a propósito, igual que getReactivationHours en
  // reactivateLeadPurchase: nunca se llama a prisma.* (fuera de tx.*) con
  // una transacción interactiva abierta.
  const protectionHours = await getContactProtectionHours();
  const leadPurchase = await prisma.$transaction(async (tx) => {
    // 1-3: la solicitud sigue disponible, el agente no la compró antes,
    // hay cupo. Se revalida aquí adentro (no se reutiliza ningún dato leído
    // antes de abrir la transacción) para que sea la fuente de verdad.
    const request = await assertPurchasable(
      tx,
      params.requestId,
      params.agentProfileId,
    );
    // Si se pasó una propiedad de origen, debe ser válida ANTES de cobrar
    // ningún crédito — si falla, no se descuenta balance ni se crea nada.
    if (params.propertyId) {
      await assertPropertyOwnership(tx, params.propertyId, params.agentProfileId);
    }
    // El costo vigente se lee dentro de la transacción: es el que se cobra
    // y el que queda guardado en el pago y el ledger.
    const cost = await getUnlockCost(request.operationType, tx);
    if (params.expectedCost !== undefined && params.expectedCost !== cost) {
      throw new PurchaseError(
        `El costo de esta solicitud cambió: ahora son ${cost} crédito${cost !== 1 ? "s" : ""}. Recarga la página para ver el costo actual y vuelve a confirmar.`,
      );
    }

    // Verificar y descontar créditos de forma atómica: el update solo
    // aplica si el saldo alcanza, así que dos clics simultáneos no pueden
    // dejar el balance en negativo ni desbloquear sin cobrar.
    const debited = await tx.agentProfile.updateMany({
      where: { id: params.agentProfileId, creditsBalance: { gte: cost } },
      data: { creditsBalance: { decrement: cost } },
    });
    if (debited.count === 0) {
      throw new PurchaseError(
        `No tienes créditos suficientes para desbloquear este lead (cuesta ${cost} créditos).`,
      );
    }
    const agentAfter = await tx.agentProfile.findUniqueOrThrow({
      where: { id: params.agentProfileId },
      select: { creditsBalance: true },
    });

    // 4: crear el registro del desbloqueo. Payment se mantiene como
    // registro de la "transacción" (reutilizando el modelo existente en
    // vez de duplicarlo), ya confirmado porque el cobro en créditos es
    // síncrono — no hay nada async que esperar como con Stripe.
    const payment = await tx.payment.create({
      data: {
        agentId: params.agentProfileId,
        requestId: request.id,
        amount: cost,
        currency: "credit",
        status: "SUCCEEDED",
        confirmedAt: new Date(),
      },
    });
    const created = await tx.leadPurchase.create({
      data: {
        requestId: request.id,
        agentId: params.agentProfileId,
        paymentId: payment.id,
        propertyId: params.propertyId ?? null,
        pricePaid: cost,
        creditsUsed: cost,
        status: "PURCHASED",
      },
    });

    await tx.contactExchange.create({
      data: {
        requestId: request.id,
        leadPurchaseId: created.id,
        buyerId: request.buyer.userId,
        agentId: params.agentUserId,
        protectedUntil: computeContactProtectionDeadline(
          new Date(),
          protectionHours,
        ),
      },
    });

    // PR #16: el hilo de conversación nace junto con el LeadPurchase y el
    // ContactExchange, en la misma transacción — nunca de forma perezosa
    // en el primer mensaje. Sin backfill: los LeadPurchase anteriores a
    // este cambio quedan sin Conversation.
    await tx.conversation.create({
      data: { leadPurchaseId: created.id },
    });

    // 5: registrar la transacción negativa en el ledger de créditos.
    await tx.creditLedgerEntry.create({
      data: {
        agentId: params.agentProfileId,
        amount: -cost,
        balanceAfter: agentAfter.creditsBalance,
        reason: "LEAD_UNLOCK",
        description: `Desbloqueo de solicitud de ${request.operationType === "COMPRAR" ? "compra" : "alquiler"}`,
        leadPurchaseId: created.id,
      },
    });

    await tx.leadStatusHistory.create({
      data: {
        requestId: request.id,
        leadPurchaseId: created.id,
        fromStatus: "AVAILABLE",
        toStatus: "PURCHASED",
      },
    });

    // 6: solo llegar hasta acá (transacción confirmada) permite acceder al
    // contacto — las páginas que lo muestran solo consultan LeadPurchase
    // filas que ya existen y confirmaron, nunca un estado intermedio.
    return created;
  });

  // Efectos secundarios fuera de la transacción principal (no deben poder
  // hacer rollback del cobro si fallan).
  const full = await prisma.leadPurchase.findUniqueOrThrow({
    where: { id: leadPurchase.id },
    include: {
      request: { include: { buyer: { include: { user: true } } } },
      agent: { include: { user: true } },
    },
  });

  await recomputeRequestStatus(full.requestId);
  await notify(
    full.request.buyer.userId,
    "lead_purchased_buyer",
    "Un agente desbloqueó tu solicitud",
    `${full.agent.user.name} desbloqueó tu solicitud y ahora tienes sus datos de contacto.`,
  );
  await notify(
    full.agent.userId,
    "lead_purchased_agent",
    "Compraste un lead",
    `Compraste el lead de ${buyerNameForAgent(full.request)}. Ya puedes escribirle por el chat.`,
  );
  await logEvent("lead_purchased", {
    requestId: full.requestId,
    agentId: full.agentId,
  });
  await logEvent("contact_revealed", {
    requestId: full.requestId,
    agentId: full.agentId,
  });
  await logAudit({
    userId: full.agent.userId,
    action: "LEAD_PURCHASED",
    entityType: "LeadPurchase",
    entityId: full.id,
  });

  return full;
}

// Nota sobre la sección 27: el contacto nunca se filtra desde aquí — las
// páginas de agente/buyer ya consultan getPurchasedLeadDetail /
// getBuyerRequestDetail, que solo devuelven filas donde agentId/buyerId
// coincide con el perfil autenticado. No hay otro camino para leerlo.

// ---------- Liberar / feedback / reactivación (secciones 20-23) ----------

export async function releaseLead(
  agentProfileId: string,
  leadPurchaseId: string,
  reason: string,
) {
  const purchase = await prisma.leadPurchase.findUnique({
    where: { id: leadPurchaseId },
  });
  if (!purchase || purchase.agentId !== agentProfileId) {
    throw new PurchaseError("No autorizado.");
  }
  // CAS: la condición de estado (y la propiedad, repetida acá) viaja en el
  // WHERE de la misma escritura — si una devolución se puso PENDING justo
  // antes, este update no afecta ninguna fila y falla limpio, en vez de
  // pisar un estado reservado para approveRefund/rejectRefund.
  const cas = await prisma.leadPurchase.updateMany({
    where: {
      id: leadPurchaseId,
      agentId: agentProfileId,
      status: { in: MODIFIABLE_BY_LEGACY_ACTIONS },
    },
    data: { status: "RELEASED", releasedAt: new Date(), releaseReason: reason },
  });
  if (cas.count === 0) {
    throw new PurchaseError("Este lead ya no está activo.");
  }
  await recordStatusChange(purchase.requestId, purchase.status, "RELEASED", {
    reason,
    leadPurchaseId,
  });
  await recomputeRequestStatus(purchase.requestId);
  await logEvent("lead_released", {
    requestId: purchase.requestId,
    agentId: agentProfileId,
  });
}

// Sección 7: el agente marca que agendó una cita/visita con el interesado.
export async function markAppointmentScheduled(
  agentProfileId: string,
  leadPurchaseId: string,
) {
  const purchase = await prisma.leadPurchase.findUnique({
    where: { id: leadPurchaseId },
  });
  if (!purchase || purchase.agentId !== agentProfileId) {
    throw new PurchaseError("No autorizado.");
  }
  const cas = await prisma.leadPurchase.updateMany({
    where: {
      id: leadPurchaseId,
      agentId: agentProfileId,
      status: { in: MODIFIABLE_BY_LEGACY_ACTIONS },
    },
    data: { status: "APPOINTMENT_SCHEDULED" },
  });
  if (cas.count === 0) {
    throw new PurchaseError("Este lead ya no está activo.");
  }
  await recordStatusChange(
    purchase.requestId,
    purchase.status,
    "APPOINTMENT_SCHEDULED",
    { leadPurchaseId },
  );
  await logEvent("lead_contacted", {
    requestId: purchase.requestId,
    agentId: agentProfileId,
    metadata: { appointmentScheduled: true },
  });
}

// El buyer confirmando "el agente me contactó" cuenta como que el lead
// "respondió" (RESPONDED): es la confirmación positiva que hace que la
// garantía de devolución ya no aplique sobre este lead.
const OUTCOME_TO_STATUS = {
  CONTACTED: "RESPONDED",
  NO_CONTACT: "NO_CONTACT",
  NO_MATCH: "NO_MATCH",
} as const;

// El buyer marca "qué ocurrió" con un agente puntual (sección 20). Las
// opciones que no son sobre un agente puntual (ya encontré propiedad / quiero
// seguir buscando) actúan sobre la solicitud completa, no sobre la compra.
export async function markBuyerOutcome(
  buyerProfileId: string,
  leadPurchaseId: string,
  outcome: "CONTACTED" | "NO_CONTACT" | "NO_MATCH" | "BUYER_CLOSED_FOUND" | "KEEP_SEARCHING",
) {
  const purchase = await prisma.leadPurchase.findUnique({
    where: { id: leadPurchaseId },
    include: { request: true },
  });
  if (!purchase || purchase.request.buyerId !== buyerProfileId) {
    throw new PurchaseError("No autorizado.");
  }

  if (outcome === "BUYER_CLOSED_FOUND") {
    await recordStatusChange(purchase.requestId, purchase.request.status, "CERRADA");
    await prisma.propertyRequest.update({
      where: { id: purchase.requestId },
      data: { status: "CERRADA" },
    });
    await logEvent("request_closed", { requestId: purchase.requestId });
    return;
  }
  if (outcome === "KEEP_SEARCHING") {
    // No cambia el estado del lead; solo alimenta la señal de confianza
    // "ha confirmado que sigue buscando" (sección 3).
    await prisma.buyerProfile.update({
      where: { id: buyerProfileId },
      data: { lastConfirmedSearchingAt: new Date() },
    });
    return;
  }

  const newStatus = OUTCOME_TO_STATUS[outcome];
  // Guarda nueva (ver auditoría de la Etapa 1): antes no había ninguna
  // condición de estado para estas tres ramas tampoco.
  const cas = await prisma.leadPurchase.updateMany({
    where: {
      id: leadPurchaseId,
      status: { in: MODIFIABLE_BY_LEGACY_ACTIONS },
      request: { buyerId: buyerProfileId },
    },
    data: { status: newStatus },
  });
  if (cas.count === 0) {
    throw new PurchaseError("Este lead ya no está activo.");
  }
  await recordStatusChange(purchase.requestId, purchase.status, newStatus, {
    leadPurchaseId,
  });
  await recomputeRequestStatus(purchase.requestId);
}

export function isEligibleForReactivation(
  purchase: { status: string; purchasedAt: Date },
  reactivationHours: number,
): boolean {
  if (!REACTIVATION_ELIGIBLE_STATUSES.includes(purchase.status as never)) {
    return false;
  }
  const elapsedHours =
    (Date.now() - purchase.purchasedAt.getTime()) / (1000 * 60 * 60);
  return elapsedHours >= reactivationHours;
}

// Función administrativa/manual de reactivación (sección 20): no hay cron,
// un admin la dispara desde /admin cuando ya pasaron las horas configuradas.
export async function reactivateLeadPurchase(
  adminUserId: string,
  leadPurchaseId: string,
) {
  const purchase = await prisma.leadPurchase.findUniqueOrThrow({
    where: { id: leadPurchaseId },
  });
  const reactivationHours = await getReactivationHours();
  if (!isEligibleForReactivation(purchase, reactivationHours)) {
    throw new PurchaseError(
      `Este lead todavía no cumple las ${reactivationHours}h mínimas o no está en un estado reactivable.`,
    );
  }
  // CAS: mismo conjunto de elegibilidad de siempre (NO_CONTACT/NO_MATCH,
  // ya excluye REFUND_REQUESTED/REFUNDED por diseño) — solo se vuelve
  // atómico frente a una devolución que se solicite en el instante entre
  // la validación de arriba y esta escritura. La autorización de admin
  // (requireAdmin) ocurre en la capa de Server Action, no es una condición
  // de esta fila.
  const cas = await prisma.leadPurchase.updateMany({
    where: { id: leadPurchaseId, status: { in: REACTIVATION_ELIGIBLE_STATUSES } },
    data: { status: "REACTIVATED" },
  });
  if (cas.count === 0) {
    throw new PurchaseError(
      `Este lead todavía no cumple las ${reactivationHours}h mínimas o no está en un estado reactivable.`,
    );
  }
  await recordStatusChange(purchase.requestId, purchase.status, "REACTIVATED", {
    leadPurchaseId,
    changedByUserId: adminUserId,
  });
  await recomputeRequestStatus(purchase.requestId);
  await logAudit({
    userId: adminUserId,
    action: "LEAD_REACTIVATED",
    entityType: "LeadPurchase",
    entityId: leadPurchaseId,
  });
  const full = await prisma.leadPurchase.findUniqueOrThrow({
    where: { id: leadPurchaseId },
    include: { agent: true },
  });
  await logEvent("lead_reactivated", {
    requestId: full.requestId,
    agentId: full.agentId,
  });
}

// ---------- Garantía del lead: devolución de crédito (secciones 7-9) ----------
//
// Historial completo por intento (RefundRequest), nunca sobrescrito. Tres
// categorías con reglas de elegibilidad distintas; NO_RESPONSE/LEAD_QUALITY
// quedan bloqueadas en cuanto externalContactRevealedAt se fija;
// PLATFORM_ERROR sigue siendo reclamable siempre. category es inmutable
// tras crear — ninguna función de este archivo la modifica.

export function isEligibleForRefundCategory(
  category: RefundRequestCategory,
  purchase: {
    status: LeadPurchaseStatus;
    contactedAt: Date | null;
    externalContactRevealedAt: Date | null;
  },
  refundEligibleHours: number,
): boolean {
  // La regla y sus causas viven en refundEligibility.ts; aquí solo se responde sí o no.
  return refundBlock(category, purchase, refundEligibleHours) === null;
}

// El agente pide la devolución de su crédito (sección 8): solo queda
// pendiente de revisión manual, nunca se aprueba sola. Máximo una PENDING
// por lead (índice único parcial + este chequeo bajo el lock). El lock
// FOR UPDATE sobre LeadPurchase es la primera operación de la transacción
// (protocolo uniforme de las 8 funciones nuevas) — las condiciones de
// elegibilidad se reevalúan sobre esa misma fila bloqueada, nunca sobre
// una lectura previa.
export async function requestRefund(params: {
  agentProfileId: string;
  agentUserId: string;
  leadPurchaseId: string;
  category: RefundRequestCategory;
  reason: string;
  evidence?: string;
}) {
  // Zod es la fuente única de verdad de estas reglas (también las valida
  // requestRefundSchema en el límite del Server Action) — el servicio las
  // re-valida acá como defensa en profundidad, mismo patrón que
  // parseTextBody/sendTextMessageSchema en conversation.ts.
  const parsedReason = refundReasonSchema.safeParse(params.reason);
  if (!parsedReason.success) {
    throw new PurchaseError(parsedReason.error.issues[0]?.message ?? "Motivo inválido.");
  }
  const parsedEvidence = refundEvidenceSchema.safeParse(params.evidence);
  if (!parsedEvidence.success) {
    throw new PurchaseError(parsedEvidence.error.issues[0]?.message ?? "Evidencia inválida.");
  }
  const reason = parsedReason.data;
  const evidence = parsedEvidence.data || null;

  const refundEligibleHours = await getRefundEligibleHours();
  const created = await prisma.$transaction(async (tx) => {
    const lp = await lockLeadPurchaseForAgent(tx, params.leadPurchaseId, params.agentProfileId);

    const existingPending = await tx.refundRequest.findFirst({
      where: { leadPurchaseId: params.leadPurchaseId, status: "PENDING" },
      select: { id: true },
    });
    if (existingPending) {
      throw new PurchaseError("Ya hay una solicitud de devolución pendiente para este lead.");
    }

    // Un admin ya evaluó y rechazó esta misma categoría para este lead: no
    // deja re-presentarla. Sin este chequeo, rejectRefund revierte el
    // status a leadPurchaseStatusBefore (no a CLOSED) para que el agente
    // pueda seguir operando el lead, pero eso también deja intactas las
    // mismas condiciones de elegibilidad que ya cumplía antes del rechazo
    // (ej. NO_RESPONSE: mismo contactedAt, mismo elapsedHours) — sin este
    // guardrail, permitiría re-presentar la misma categoría ya rechazada
    // de inmediato, sin ningún período de espera.
    const existingRejectedSameCategory = await tx.refundRequest.findFirst({
      where: { leadPurchaseId: params.leadPurchaseId, category: params.category, status: "REJECTED" },
      select: { id: true },
    });
    if (existingRejectedSameCategory) {
      throw new PurchaseError(
        "Ya se rechazó una solicitud de esta categoría para este lead. Si corresponde, elige otra categoría.",
      );
    }

    // Misma regla de siempre, pero el error dice cuál es la causa y, si solo falta
    // tiempo, desde cuándo se podrá pedir.
    const block = refundBlock(params.category, lp, refundEligibleHours);
    if (block) {
      throw new PurchaseError(refundBlockMessage(block, params.category));
    }

    const cas = await tx.leadPurchase.updateMany({
      where: { id: params.leadPurchaseId, status: lp.status },
      data: { status: "REFUND_REQUESTED", refundRequestedAt: new Date() },
    });
    if (cas.count === 0) {
      throw new PurchaseError("El estado del lead cambió, intenta de nuevo.");
    }

    let row;
    try {
      row = await tx.refundRequest.create({
        data: {
          leadPurchaseId: params.leadPurchaseId,
          requestedByUserId: params.agentUserId,
          category: params.category,
          reason,
          evidence,
          leadPurchaseStatusBefore: lp.status,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new PurchaseError("Ya hay una solicitud de devolución pendiente para este lead.");
      }
      throw e;
    }

    // La RefundAudit nace atómicamente con su RefundRequest, no vía
    // backfill perezoso en listRefundRequests (ver comentario en admin.ts)
    // — así ningún caller que no sea la página admin (un script, una API
    // futura, un test) puede encontrarse con approveRefund/rejectRefund
    // bloqueados por una fila que nadie creó todavía.
    await tx.refundAudit.create({ data: { refundRequestId: row.id } });

    // recordStatusChange ahora acepta `tx` (Etapa 2.1): queda DENTRO de
    // esta misma transacción, reutilizando su conexión — ya no compite por
    // una segunda conexión del pool mientras `tx` sostiene el FOR UPDATE
    // (esa competencia, con el cliente prisma global, era la causa del
    // autobloqueo encontrado en la Etapa 2). El historial ahora es atómico
    // con el cambio de estado que describe.
    await recordStatusChange(
      lp.requestId,
      lp.status,
      "REFUND_REQUESTED",
      { leadPurchaseId: row.leadPurchaseId },
      tx,
    );

    return { row, requestId: lp.requestId };
  });

  // recomputeRequestStatus queda fuera a propósito: es una recomputación
  // derivada y autocurable (no forma parte del registro de
  // auditoría/historial que debe ser atómico), y meterla en esta
  // transacción ampliaría el bloqueo a PropertyRequest, que ninguna de las
  // 8 funciones nuevas bloquea hoy.
  await recomputeRequestStatus(created.requestId);
  return created.row;
}

// El administrador aprueba o rechaza (sección 9) — siempre manual, nunca
// automático. Ambas bloquean LeadPurchase primero (mismo protocolo), y
// condicionan tanto el RefundRequest como el LeadPurchase a su estado
// vigente dentro de la transacción: si dos admins deciden casi al mismo
// tiempo, solo el primero surte efecto.
export async function approveRefund(params: {
  adminUserId: string;
  refundRequestId: string;
  decisionReason: string;
}) {
  const parsedReason = decisionReasonSchema.safeParse(params.decisionReason);
  if (!parsedReason.success) {
    throw new PurchaseError(parsedReason.error.issues[0]?.message ?? "Motivo inválido.");
  }
  const decisionReason = parsedReason.data;

  const result = await prisma.$transaction(async (tx) => {
    const request = await tx.refundRequest.findUnique({
      where: { id: params.refundRequestId },
      select: { id: true, leadPurchaseId: true },
    });
    if (!request) throw new PurchaseError("Solicitud de devolución no encontrada.");

    // completedAt es inmutable una vez fijado (ver updateRefundAuditChecklist),
    // así que este chequeo no necesita el lock de LeadPurchase para ser
    // seguro: nada puede "des-completar" la auditoría entre esta lectura y
    // el CAS de más abajo.
    const audit = await tx.refundAudit.findUnique({
      where: { refundRequestId: request.id },
      select: { completedAt: true },
    });
    if (!audit?.completedAt) {
      throw new PurchaseError("Tienes que completar la auditoría antes de aprobar esta solicitud.");
    }

    const rows = await tx.$queryRaw<
      { id: string; requestId: string; agentId: string; status: LeadPurchaseStatus; creditsUsed: number }[]
    >`SELECT id, "requestId", "agentId", status, "creditsUsed" FROM "LeadPurchase" WHERE id = ${request.leadPurchaseId} FOR UPDATE`;
    const lp = rows[0];
    if (!lp || lp.status !== "REFUND_REQUESTED") {
      throw new PurchaseError("Esta solicitud de devolución ya fue procesada o no existe.");
    }

    // CAS: la condición status: "PENDING" es lo único que decide si esta
    // decisión surte efecto — decisionReason queda escrito acá dentro de
    // la misma escritura condicionada, nunca en una actualización
    // posterior, así que una RefundRequest ya decidida es estructuralmente
    // inmodificable (ninguna función de este archivo vuelve a tocar
    // decisionReason una vez puesto).
    const cas = await tx.refundRequest.updateMany({
      where: { id: params.refundRequestId, status: "PENDING" },
      data: {
        status: "APPROVED",
        decidedByUserId: params.adminUserId,
        decidedAt: new Date(),
        decisionReason,
      },
    });
    if (cas.count === 0) {
      throw new PurchaseError("Esta solicitud de devolución ya fue procesada o no existe.");
    }

    await tx.leadPurchase.update({
      where: { id: request.leadPurchaseId },
      data: { status: "REFUNDED", refundedAt: new Date() },
    });

    const agentAfter = await tx.agentProfile.update({
      where: { id: lp.agentId },
      data: { creditsBalance: { increment: lp.creditsUsed } },
    });
    await tx.creditLedgerEntry.create({
      data: {
        agentId: lp.agentId,
        amount: lp.creditsUsed,
        balanceAfter: agentAfter.creditsBalance,
        reason: "REFUND_APPROVED",
        description: "Devolución de crédito aprobada",
        leadPurchaseId: request.leadPurchaseId,
      },
    });

    // recordStatusChange y logAudit ahora aceptan `tx` (Etapa 2.1): quedan
    // DENTRO de esta misma transacción, reutilizando su conexión — ya no
    // compiten por una segunda conexión del pool mientras `tx` sostiene el
    // FOR UPDATE (esa competencia, con el cliente prisma global, era la
    // causa del autobloqueo encontrado en la Etapa 2). Historial y
    // auditoría ahora son atómicos con el cambio de estado y el crédito.
    await recordStatusChange(
      lp.requestId,
      "REFUND_REQUESTED",
      "REFUNDED",
      { leadPurchaseId: request.leadPurchaseId, changedByUserId: params.adminUserId },
      tx,
    );
    await logAudit(
      {
        userId: params.adminUserId,
        action: "REFUND_APPROVED",
        entityType: "RefundRequest",
        entityId: request.id,
        metadata: { decisionReason, leadPurchaseId: request.leadPurchaseId },
      },
      tx,
    );

    return { requestId: lp.requestId };
  });

  // recomputeRequestStatus queda fuera a propósito — ver el comentario
  // equivalente en requestRefund.
  await recomputeRequestStatus(result.requestId);
}

// Al rechazar, LeadPurchase.status vuelve exactamente a lo que tenía antes
// de esta solicitud (leadPurchaseStatusBefore) — no a CLOSED — para que el
// agente pueda presentar otra RefundRequest más adelante si corresponde,
// sujeta a las reglas de elegibilidad vigentes en ese momento.
export async function rejectRefund(params: {
  adminUserId: string;
  refundRequestId: string;
  decisionReason: string;
}) {
  const parsedReason = decisionReasonSchema.safeParse(params.decisionReason);
  if (!parsedReason.success) {
    throw new PurchaseError(parsedReason.error.issues[0]?.message ?? "Motivo inválido.");
  }
  const decisionReason = parsedReason.data;

  const result = await prisma.$transaction(async (tx) => {
    const request = await tx.refundRequest.findUnique({
      where: { id: params.refundRequestId },
      select: { id: true, leadPurchaseId: true, leadPurchaseStatusBefore: true },
    });
    if (!request) throw new PurchaseError("Solicitud de devolución no encontrada.");

    // Mismo chequeo y mismo razonamiento que en approveRefund.
    const audit = await tx.refundAudit.findUnique({
      where: { refundRequestId: request.id },
      select: { completedAt: true },
    });
    if (!audit?.completedAt) {
      throw new PurchaseError("Tienes que completar la auditoría antes de rechazar esta solicitud.");
    }

    const rows = await tx.$queryRaw<
      { id: string; requestId: string; status: LeadPurchaseStatus }[]
    >`SELECT id, "requestId", status FROM "LeadPurchase" WHERE id = ${request.leadPurchaseId} FOR UPDATE`;
    const lp = rows[0];
    if (!lp || lp.status !== "REFUND_REQUESTED") {
      throw new PurchaseError("Esta solicitud de devolución ya fue procesada o no existe.");
    }

    // Mismo CAS/inmutabilidad que approveRefund: decisionReason se escribe
    // únicamente en esta actualización condicionada a status: "PENDING".
    const cas = await tx.refundRequest.updateMany({
      where: { id: params.refundRequestId, status: "PENDING" },
      data: {
        status: "REJECTED",
        decidedByUserId: params.adminUserId,
        decidedAt: new Date(),
        decisionReason,
      },
    });
    if (cas.count === 0) {
      throw new PurchaseError("Esta solicitud de devolución ya fue procesada o no existe.");
    }

    await tx.leadPurchase.update({
      where: { id: request.leadPurchaseId },
      data: { status: request.leadPurchaseStatusBefore },
    });

    // recordStatusChange y logAudit ahora aceptan `tx` (Etapa 2.1): ver el
    // comentario equivalente en approveRefund.
    await recordStatusChange(
      lp.requestId,
      "REFUND_REQUESTED",
      request.leadPurchaseStatusBefore,
      { leadPurchaseId: request.leadPurchaseId, changedByUserId: params.adminUserId },
      tx,
    );
    await logAudit(
      {
        userId: params.adminUserId,
        action: "REFUND_REJECTED",
        entityType: "RefundRequest",
        entityId: request.id,
        metadata: { decisionReason, leadPurchaseId: request.leadPurchaseId },
      },
      tx,
    );

    return { requestId: lp.requestId };
  });

  // recomputeRequestStatus queda fuera a propósito — ver el comentario
  // equivalente en requestRefund.
  await recomputeRequestStatus(result.requestId);
}

// ---------- Auditoría de devolución (RefundAudit, Etapa 2) ----------
//
// Checklist mínimo uniforme: isAuditComplete exige los 6 ítems para las 3
// categorías por igual — decisión explícita (más simple, más segura), no
// un descuido; no hay hoy una regla distinta por RefundRequest.category.
// Se puede refinar después sin romper la firma de estas funciones.

export type RefundAuditChecklist = {
  reviewedClaimInfo: boolean;
  reviewedOriginalRequest: boolean;
  reviewedConversation: boolean;
  reviewedOperationHistory: boolean;
  reviewedContactReveal: boolean;
  reviewedPaymentAndCredits: boolean;
};

export function isAuditComplete(audit: RefundAuditChecklist): boolean {
  return (
    audit.reviewedClaimInfo &&
    audit.reviewedOriginalRequest &&
    audit.reviewedConversation &&
    audit.reviewedOperationHistory &&
    audit.reviewedContactReveal &&
    audit.reviewedPaymentAndCredits
  );
}

// Marca/desmarca ítems del checklist y/o actualiza notes. CAS sobre
// completedAt: null — una vez completada, la auditoría es inmutable (mismo
// criterio que decisionReason en RefundRequest), así que esta función no
// puede alterarla ni por error.
export async function updateRefundAuditChecklist(params: {
  refundRequestId: string;
  patch: Partial<RefundAuditChecklist> & { notes?: string | null };
}): Promise<void> {
  const parsedNotes =
    params.patch.notes === undefined
      ? undefined
      : refundAuditNotesSchema.safeParse(params.patch.notes ?? "");
  if (parsedNotes && !parsedNotes.success) {
    throw new PurchaseError(parsedNotes.error.issues[0]?.message ?? "Notas inválidas.");
  }

  const cas = await prisma.refundAudit.updateMany({
    where: { refundRequestId: params.refundRequestId, completedAt: null },
    data: {
      ...params.patch,
      notes: parsedNotes ? parsedNotes.data || null : undefined,
    },
  });
  if (cas.count === 0) {
    throw new PurchaseError("Esta auditoría ya fue completada, o no existe para esta solicitud.");
  }
}

// Completa la auditoría: exige isAuditComplete sobre el estado actual del
// checklist, y fija completedAt/completedByUserId con el mismo CAS
// (completedAt: null) que updateRefundAuditChecklist, para que dos admins
// no puedan completarla dos veces.
export async function completeRefundAudit(params: {
  refundRequestId: string;
  adminUserId: string;
}): Promise<void> {
  const audit = await prisma.refundAudit.findUnique({
    where: { refundRequestId: params.refundRequestId },
  });
  if (!audit) {
    throw new PurchaseError("Todavía no empezaste la auditoría de esta solicitud.");
  }
  if (!isAuditComplete(audit)) {
    throw new PurchaseError(
      "Tienes que marcar los 6 ítems del checklist antes de completar la auditoría.",
    );
  }

  const cas = await prisma.refundAudit.updateMany({
    where: { refundRequestId: params.refundRequestId, completedAt: null },
    data: { completedAt: new Date(), completedByUserId: params.adminUserId },
  });
  if (cas.count === 0) {
    throw new PurchaseError("Esta auditoría ya fue completada.");
  }

  await logAudit({
    userId: params.adminUserId,
    action: "REFUND_AUDIT_COMPLETED",
    entityType: "RefundRequest",
    entityId: params.refundRequestId,
  });
}
