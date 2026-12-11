import { requestCode } from "@/lib/requestCode";
import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { listRefundRequests } from "@/lib/services/admin";
import { isAuditComplete, type RefundAuditChecklist } from "@/lib/services/purchase";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/Button";
import { inputBase } from "@/components/ui/Field";
import { formatDate } from "@/lib/format";
import {
  PROPERTY_TYPE_LABELS,
  REFUND_CATEGORY_LABELS,
  REFUND_REQUEST_STATUS_LABELS,
} from "@/lib/enums";
import { adminNavLinks } from "../nav";
import { EvidenceList } from "@/components/EvidenceList";
import { EvidenceDeleteForm } from "./EvidenceDeleteForm";
import { isUploadInProgress } from "@/lib/services/evidence";
import {
  approveRefundAction,
  rejectRefundAction,
  updateAuditChecklistAction,
  completeAuditAction,
} from "./actions";

export const dynamic = "force-dynamic";

const STATUS_TONE = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "neutral",
} as const;

const CHECKLIST_ITEMS: { key: keyof RefundAuditChecklist; label: string }[] = [
  { key: "reviewedClaimInfo", label: "Revisé la categoría, el motivo y la evidencia de la reclamación" },
  { key: "reviewedOriginalRequest", label: "Revisé la solicitud original del comprador" },
  { key: "reviewedConversation", label: "Revisé la conversación entre agente y comprador" },
  { key: "reviewedOperationHistory", label: "Revisé el historial de estados del lead" },
  { key: "reviewedContactReveal", label: "Revisé si hubo revelación de contacto" },
  { key: "reviewedPaymentAndCredits", label: "Revisé el pago y los créditos involucrados" },
];

export default async function AdminRefundsPage() {
  const user = await requireAdmin();
  const refunds = await listRefundRequests();

  return (
    <>
      <DashboardHeader userName={user.name} links={await adminNavLinks()} />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <h1 className="text-2xl font-bold tracking-tight">
          Solicitudes de devolución
        </h1>
        <p className="mt-1 text-sm text-muted">
          Cada intento queda registrado por separado, incluidos los ya
          decididos — un lead puede tener varios a lo largo del tiempo.
        </p>

        {refunds.length === 0 ? (
          <Card className="mt-6 p-8 text-center text-sm text-muted">
            No hay solicitudes de devolución.
          </Card>
        ) : (
          <div className="mt-6 space-y-3">
            {refunds.map((r) => {
              const auditCompleted = Boolean(r.audit?.completedAt);
              const checklistSatisfied = r.audit ? isAuditComplete(r.audit) : false;
              return (
              <Card key={r.id} id={`devolucion-${r.id}`} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-xs text-muted-2">
                      LEAD #{r.leadPurchaseId.slice(0, 8).toUpperCase()} · SOLICITUD #
                      {requestCode(r.leadPurchase.requestId)}
                    </p>
                    <p className="font-semibold">
                      {PROPERTY_TYPE_LABELS[r.leadPurchase.request.propertyType]} en{" "}
                      {r.leadPurchase.request.ciudad}
                    </p>
                    <p className="text-sm text-muted">
                      Agente: {r.leadPurchase.agent.user.name} · Usuario:{" "}
                      {r.leadPurchase.request.buyer.user.name}
                    </p>
                    <p className="text-xs text-muted-2">
                      Contacto del usuario: {r.leadPurchase.request.contactPhone}
                      {" · "}
                      {r.leadPurchase.request.contactEmail ?? r.leadPurchase.request.buyer.user.email}
                    </p>
                    <p className="mt-1 text-xs text-muted-2">
                      Solicitada el {formatDate(r.requestedAt)} · Motivo:{" "}
                      {REFUND_CATEGORY_LABELS[r.category]}
                    </p>
                  </div>
                  <Badge tone={STATUS_TONE[r.status]}>
                    {REFUND_REQUEST_STATUS_LABELS[r.status]}
                  </Badge>
                </div>

                <p className="mt-3 text-sm text-foreground">{r.reason}</p>
                {r.evidence && (
                  <p className="mt-1 text-sm text-muted">Evidencia: {r.evidence}</p>
                )}

                {/* prefetch apagado: cada visita al expediente queda registrada
                    en la auditoría y no debe dispararla el navegador por su cuenta. */}
                <p className="mt-3 text-sm">
                  <Link
                    href={`/admin/devoluciones/${r.id}`}
                    prefetch={false}
                    className="text-accent hover:underline"
                  >
                    Ver conversación y expediente →
                  </Link>
                </p>

                <div className="mt-3">
                  <p className="text-sm font-semibold">Archivos de evidencia</p>
                  {/* Solo se puede borrar con el caso resuelto; el servidor lo
                      vuelve a comprobar (incluidas otras solicitudes del lead). */}
                  <EvidenceList
                    files={r.evidenceFiles}
                    renderActions={(file) =>
                      r.status !== "PENDING" &&
                      file.status !== "DELETED" &&
                      !isUploadInProgress(file) ? (
                        <EvidenceDeleteForm
                          evidenceId={file.id}
                          retry={file.status === "DELETING"}
                        />
                      ) : null
                    }
                  />
                </div>

                {r.status !== "PENDING" && (
                  <div className="mt-2 space-y-2">
                    <p className="text-xs text-muted-2">
                      Decidida el {r.decidedAt ? formatDate(r.decidedAt) : "—"}
                      {r.decidedBy ? ` por ${r.decidedBy.name}` : ""}
                      {r.decisionReason ? ` · Motivo de la decisión: ${r.decisionReason}` : ""}
                    </p>
                    {/* r.audit puede ser null en solicitudes decididas antes de la
                        Etapa 2 (PRs #29/#30), cuando approveRefund/rejectRefund
                        todavía no exigían auditoría. */}
                    {r.audit?.completedAt && (
                      <div className="rounded-card border border-border p-3 text-xs">
                        <p className="text-muted-2">
                          Auditoría completada el {formatDate(r.audit.completedAt)}
                          {r.audit.completedBy ? ` por ${r.audit.completedBy.name}` : ""}
                        </p>
                        {r.audit.notes && (
                          <p className="mt-1 text-foreground">Notas: {r.audit.notes}</p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {r.status === "PENDING" && !auditCompleted && (
                  <div className="mt-4 rounded-card border border-border p-4">
                    <p className="text-sm font-semibold">
                      Auditoría obligatoria antes de decidir
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      Marca cada punto tras revisarlo. Solo con los 6
                      marcados se habilita completar la auditoría y decidir.
                    </p>
                    <form
                      action={updateAuditChecklistAction.bind(null, r.id)}
                      className="mt-3 space-y-2"
                    >
                      {CHECKLIST_ITEMS.map(({ key, label }) => (
                        <label key={key} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            name={key}
                            defaultChecked={r.audit?.[key] ?? false}
                            className="h-4 w-4 rounded border-border accent-[var(--accent)]"
                          />
                          {label}
                        </label>
                      ))}
                      <textarea
                        name="notes"
                        defaultValue={r.audit?.notes ?? ""}
                        maxLength={2000}
                        rows={2}
                        placeholder="Notas de la auditoría (opcional)"
                        className={`${inputBase} w-full`}
                      />
                      <button type="submit" className={buttonClasses("secondary", "sm")}>
                        Guardar checklist
                      </button>
                    </form>
                    {checklistSatisfied && (
                      <form
                        action={completeAuditAction.bind(null, r.id)}
                        className="mt-2"
                      >
                        <button type="submit" className={buttonClasses("primary", "sm")}>
                          Completar auditoría
                        </button>
                      </form>
                    )}
                  </div>
                )}

                {r.status === "PENDING" && auditCompleted && (
                  <div className="mt-4 space-y-3">
                    <p className="text-xs text-muted-2">
                      Auditoría completada el{" "}
                      {r.audit?.completedAt ? formatDate(r.audit.completedAt) : "—"}
                      {r.audit?.completedBy ? ` por ${r.audit.completedBy.name}` : ""}
                    </p>
                    <p className="text-xs text-muted-2">
                      El agente verá el motivo de tu decisión para entender por qué se aprobó o se
                      rechazó. Escríbelo con claridad y sin datos internos: las notas internas van en
                      la auditoría.
                    </p>
                    <div className="flex flex-wrap gap-3">
                      <form
                        action={approveRefundAction.bind(null, r.id)}
                        className="flex min-w-[240px] flex-1 gap-2"
                      >
                        <textarea
                          name="decisionReason"
                          required
                          maxLength={1000}
                          rows={1}
                          placeholder="Motivo de la decisión (lo verá el agente)"
                          className={`${inputBase} flex-1`}
                        />
                        <button type="submit" className={buttonClasses("primary", "sm")}>
                          Aprobar (+{r.leadPurchase.creditsUsed} crédito
                          {r.leadPurchase.creditsUsed > 1 ? "s" : ""})
                        </button>
                      </form>
                      <form
                        action={rejectRefundAction.bind(null, r.id)}
                        className="flex min-w-[240px] flex-1 gap-2"
                      >
                        <textarea
                          name="decisionReason"
                          required
                          maxLength={1000}
                          rows={1}
                          placeholder="Motivo de la decisión (lo verá el agente)"
                          className={`${inputBase} flex-1`}
                        />
                        <button type="submit" className={buttonClasses("secondary", "sm")}>
                          Rechazar
                        </button>
                      </form>
                    </div>
                  </div>
                )}
              </Card>
              );
            })}
          </div>
        )}
      </main>
    </>
  );
}
