"use server";

import { revalidatePath } from "next/cache";
import { requireAgent } from "@/lib/auth";
import {
  markAppointmentScheduled,
  releaseLead,
  requestRefund,
  revealBuyerContact,
  approveContactReleaseRequest,
  rejectContactReleaseRequest,
  PurchaseError,
} from "@/lib/services/purchase";
import { CONTACT_APPROVAL_NOTICE_VERSION } from "@/lib/services/contactAccess";
import { approveContactReleaseSchema, contactReleaseIdSchema } from "@/lib/validators/contactRelease";
import { PropertyShareError } from "@/lib/services/propertyShares";
import { requestRefundSchema } from "@/lib/validators/refund";
import {
  sendTextMessageAsAgent,
  sendPropertyShareMessage,
  listMessagesForAgent,
  pollMessagesForAgent,
  ConversationError,
  type MessageCursor,
} from "@/lib/services/conversation";
import { pollLeadPurchaseIdSchema, pollCursorSchema } from "@/lib/validators/conversation";

export async function markAppointmentAction(leadPurchaseId: string) {
  const user = await requireAgent();
  await markAppointmentScheduled(user.agentProfileId!, leadPurchaseId);
  revalidatePath("/dashboard/agent/leads/purchased");
}

export async function releaseLeadAction(leadPurchaseId: string, formData: FormData) {
  const user = await requireAgent();
  const reason = String(formData.get("reason") || "Otro");
  try {
    await releaseLead(user.agentProfileId!, leadPurchaseId, reason);
  } catch (e) {
    // El botón ya se gatea por MODIFIABLE_BY_LEGACY_ACTIONS (excluye
    // REFUND_REQUESTED, ver page.tsx), así que esto solo puede pasar por
    // una carrera genuina — revalidar basta para que la UI se ponga al
    // día, sin tirar un error sin capturar.
    if (!(e instanceof PurchaseError)) throw e;
  }
  revalidatePath("/dashboard/agent/leads/purchased");
}

export type RevealContactState = { error?: string };

// El agente pide ver el contacto del comprador. Queda registrado; ver
// revealBuyerContact(). Se revalidan la lista y el detalle.
export async function revealContactAction(
  leadPurchaseId: string,
  _prev: RevealContactState,
): Promise<RevealContactState> {
  const user = await requireAgent();
  try {
    await revealBuyerContact({
      agentProfileId: user.agentProfileId!,
      agentUserId: user.id,
      leadPurchaseId,
    });
  } catch (e) {
    if (e instanceof PurchaseError) return { error: e.message };
    throw e;
  }
  revalidatePath("/dashboard/agent/leads/purchased");
  revalidatePath("/dashboard/agent/leads/purchased/[id]", "page");
  return {};
}

export type ContactReleaseDecisionState = { error?: string };

// El agente aprueba la solicitud de contacto externo del comprador y elige cuáles
// de SUS medios comparte. Ver approveContactReleaseRequest: también deja ver al
// agente el contacto del comprador y bloquea las devoluciones ordinarias.
export async function approveContactReleaseAction(
  contactReleaseRequestId: string,
  _prev: ContactReleaseDecisionState,
  formData: FormData,
): Promise<ContactReleaseDecisionState> {
  const user = await requireAgent();
  const id = contactReleaseIdSchema.safeParse(contactReleaseRequestId);
  const parsed = approveContactReleaseSchema.safeParse({ methods: formData.getAll("methods") });
  if (!id.success) return { error: id.error.issues[0]?.message ?? "Datos inválidos." };
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos." };
  try {
    await approveContactReleaseRequest({
      agentProfileId: user.agentProfileId!,
      agentUserId: user.id,
      contactReleaseRequestId: id.data,
      methods: parsed.data.methods,
      approvalNoticeVersion: CONTACT_APPROVAL_NOTICE_VERSION,
    });
  } catch (e) {
    if (e instanceof PurchaseError) return { error: e.message };
    throw e;
  }
  revalidatePath("/dashboard/agent/leads/purchased");
  revalidatePath("/dashboard/agent/leads/purchased/[id]", "page");
  return {};
}

export async function rejectContactReleaseAction(
  contactReleaseRequestId: string,
  _prev: ContactReleaseDecisionState,
): Promise<ContactReleaseDecisionState> {
  const user = await requireAgent();
  const id = contactReleaseIdSchema.safeParse(contactReleaseRequestId);
  if (!id.success) return { error: id.error.issues[0]?.message ?? "Datos inválidos." };
  try {
    await rejectContactReleaseRequest({
      agentProfileId: user.agentProfileId!,
      agentUserId: user.id,
      contactReleaseRequestId: id.data,
    });
  } catch (e) {
    if (e instanceof PurchaseError) return { error: e.message };
    throw e;
  }
  revalidatePath("/dashboard/agent/leads/purchased");
  revalidatePath("/dashboard/agent/leads/purchased/[id]", "page");
  return {};
}

export type SharePropertyState = { error?: string };

// «Enviar» una propiedad al comprador. Pasa por sendPropertyShareMessage: deja
// la propiedad como compartida, el mensaje en el chat y la copia de lo compartido
// en una sola operación. Si algo falla (propiedad no disponible, demasiados
// mensajes seguidos, conversación inexistente) se muestra el motivo en pantalla
// en vez de la página de error.
export async function sharePropertyAction(
  leadPurchaseId: string,
  propertyId: string,
  _prev: SharePropertyState,
): Promise<SharePropertyState> {
  const user = await requireAgent();
  try {
    await sendPropertyShareMessage({
      agentUserId: user.id,
      agentProfileId: user.agentProfileId!,
      leadPurchaseId,
      propertyId,
    });
  } catch (e) {
    if (e instanceof ConversationError || e instanceof PropertyShareError) return { error: e.message };
    throw e;
  }
  revalidatePath("/dashboard/agent/leads/purchased");
  revalidatePath("/dashboard/agent/leads/purchased/[id]", "page");
  return {};
}

export type RequestRefundState = { error?: string };

// Sección 8: pide la devolución del crédito de este lead. Queda pendiente
// de revisión por un admin, no se acredita nada todavía.
//
// Categoría/motivo/evidencia (Etapa 2.1): la elegibilidad real de cada
// categoría sigue siendo responsabilidad exclusiva de requestRefund() — lo
// que llega acá desde el formulario nunca decide por sí solo si la
// solicitud es válida, el servidor la vuelve a evaluar igual que antes.
export async function requestRefundAction(
  leadPurchaseId: string,
  _prev: RequestRefundState,
  formData: FormData,
): Promise<RequestRefundState> {
  const user = await requireAgent();
  const parsed = requestRefundSchema.safeParse({
    category: formData.get("category"),
    reason: formData.get("reason"),
    evidence: formData.get("evidence") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos." };
  }
  try {
    await requestRefund({
      agentProfileId: user.agentProfileId!,
      agentUserId: user.id,
      leadPurchaseId,
      category: parsed.data.category,
      reason: parsed.data.reason,
      evidence: parsed.data.evidence,
    });
  } catch (e) {
    if (e instanceof PurchaseError) return { error: e.message };
    throw e;
  }
  revalidatePath("/dashboard/agent/leads/purchased");
  return {};
}

// ---------- Chat de la conversación (PR #17) ----------
//
// Sin página ni componente de chat todavía (ver auditoría previa a este
// PR) — por eso ninguna de las tres llama a revalidatePath: no existe
// hoy ninguna ruta que muestre estos datos.

export type SendConversationMessageState = { error?: string };

export async function sendConversationTextMessageAction(
  leadPurchaseId: string,
  _prev: SendConversationMessageState,
  formData: FormData,
): Promise<SendConversationMessageState> {
  const user = await requireAgent();
  try {
    await sendTextMessageAsAgent({
      agentUserId: user.id,
      agentProfileId: user.agentProfileId!,
      leadPurchaseId,
      body: String(formData.get("body") || ""),
    });
  } catch (e) {
    if (e instanceof ConversationError) return { error: e.message };
    throw e;
  }
  return {};
}

export async function listConversationMessagesAction(
  leadPurchaseId: string,
  cursor?: MessageCursor,
  limit?: number,
) {
  const user = await requireAgent();
  return listMessagesForAgent(user.agentProfileId!, leadPurchaseId, { cursor, limit });
}

// Polling (fase 1 de tiempo real): ver el comentario equivalente en
// dashboard/buyer/solicitudes/[id]/actions.ts — mismo contrato, otro rol.
//
// Validación (fase 1.1): rechaza una forma inválida de leadPurchaseId/after
// ANTES de tocar la base de datos. No reemplaza la autorización real —
// pollMessagesForAgent sigue resolviendo la conversación exclusivamente vía
// getConversationForAgent, filtrado por el agentProfileId de la sesión.
export async function pollConversationAction(leadPurchaseId: string, after: MessageCursor | null) {
  const user = await requireAgent();
  const parsedLeadPurchaseId = pollLeadPurchaseIdSchema.parse(leadPurchaseId);
  const parsedAfter = pollCursorSchema.parse(after);
  return pollMessagesForAgent(user.agentProfileId!, user.id, parsedLeadPurchaseId, parsedAfter);
}
