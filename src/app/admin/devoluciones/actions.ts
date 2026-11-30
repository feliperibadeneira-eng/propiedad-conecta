"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import {
  approveRefund,
  rejectRefund,
  updateRefundAuditChecklist,
  completeRefundAudit,
  PurchaseError,
  type RefundAuditChecklist,
} from "@/lib/services/purchase";
import { deleteEvidence, EvidenceError } from "@/lib/services/evidence";
import { getEvidenceStorage, StorageNotConfiguredError } from "@/lib/storage";

const CHECKLIST_FIELDS: (keyof RefundAuditChecklist)[] = [
  "reviewedClaimInfo",
  "reviewedOriginalRequest",
  "reviewedConversation",
  "reviewedOperationHistory",
  "reviewedContactReveal",
  "reviewedPaymentAndCredits",
];

// Un solo form con los 6 checkboxes + notes, enviados todos juntos —
// un checkbox desmarcado simplemente no aparece en el FormData, así que
// formData.get(field) === "on" cubre ambos casos sin ambigüedad.
export async function updateAuditChecklistAction(refundRequestId: string, formData: FormData) {
  await requireAdmin();
  const patch: Partial<RefundAuditChecklist> & { notes?: string } = {};
  for (const field of CHECKLIST_FIELDS) {
    patch[field] = formData.get(field) === "on";
  }
  patch.notes = String(formData.get("notes") || "");
  try {
    await updateRefundAuditChecklist({ refundRequestId, patch });
  } catch (e) {
    if (!(e instanceof PurchaseError)) throw e;
  }
  revalidatePath("/admin/devoluciones");
}

// Sin inputs propios: completeRefundAudit relee el checklist ya guardado
// por updateAuditChecklistAction, así que no hay nada que parsear acá. La
// página solo renderiza este form cuando isAuditComplete ya dio true sobre
// el estado cargado, pero completeRefundAudit lo revalida igual del lado
// del servidor.
export async function completeAuditAction(refundRequestId: string, _formData: FormData) {
  const admin = await requireAdmin();
  try {
    await completeRefundAudit({ refundRequestId, adminUserId: admin.id });
  } catch (e) {
    if (!(e instanceof PurchaseError)) throw e;
  }
  revalidatePath("/admin/devoluciones");
}

// Opera directamente sobre refundRequestId (Etapa 2.1) — ya no infiere la
// solicitud pendiente desde LeadPurchase.status, porque la página ahora
// lista por RefundRequest y cada fila ya conoce su propio id.
export async function approveRefundAction(refundRequestId: string, formData: FormData) {
  const admin = await requireAdmin();
  const decisionReason = String(formData.get("decisionReason") || "");
  try {
    await approveRefund({ adminUserId: admin.id, refundRequestId, decisionReason });
  } catch (e) {
    if (!(e instanceof PurchaseError)) throw e;
    // Ya fue procesada (ej. doble clic) o el motivo quedó vacío tras
    // trim(): no hay más que hacer, el `required` del textarea cubre el
    // caso normal.
  }
  revalidatePath("/admin/devoluciones");
}

export async function rejectRefundAction(refundRequestId: string, formData: FormData) {
  const admin = await requireAdmin();
  const decisionReason = String(formData.get("decisionReason") || "");
  try {
    await rejectRefund({ adminUserId: admin.id, refundRequestId, decisionReason });
  } catch (e) {
    if (!(e instanceof PurchaseError)) throw e;
  }
  revalidatePath("/admin/devoluciones");
}

export type DeleteEvidenceState = { error?: string };

export async function deleteEvidenceAction(
  evidenceId: string,
  _prev: DeleteEvidenceState,
  formData: FormData,
): Promise<DeleteEvidenceState> {
  const admin = await requireAdmin();
  let error: string | undefined;
  try {
    await deleteEvidence(
      {
        adminUserId: admin.id,
        evidenceId,
        reason: String(formData.get("reason") || ""),
        confirmed: formData.get("confirm") === "on",
      },
      await getEvidenceStorage(),
    );
  } catch (e) {
    if (!(e instanceof EvidenceError) && !(e instanceof StorageNotConfiguredError)) throw e;
    error = e.message;
  }
  // También tras un fallo: el archivo puede haber quedado en DELETING.
  revalidatePath("/admin/devoluciones");
  return { error };
}
