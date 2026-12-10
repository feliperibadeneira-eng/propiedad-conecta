import { formatDate } from "@/lib/format";
import type { RefundRequestStatus } from "@/generated/prisma/enums";

// La respuesta de administración a una devolución, para que el agente entienda la
// decisión. No muestra nada mientras la solicitud sigue pendiente.
export function RefundDecisionNote({
  status,
  decidedAt,
  decisionReason,
}: {
  status: RefundRequestStatus;
  decidedAt: Date | null;
  decisionReason: string | null;
}) {
  if (status === "PENDING") return null;
  const approved = status === "APPROVED";
  return (
    <div className="mt-3 rounded-control border border-border bg-surface-hover px-3 py-2 text-sm">
      <p className={`font-medium ${approved ? "text-success" : "text-foreground"}`}>
        Devolución {approved ? "aprobada" : "rechazada"}
        {decidedAt ? ` el ${formatDate(decidedAt)}` : ""}
      </p>
      {decisionReason && (
        <p className="mt-1 whitespace-pre-wrap break-words text-muted">
          <span className="font-medium text-foreground">Respuesta de administración:</span>{" "}
          {decisionReason}
        </p>
      )}
    </div>
  );
}
