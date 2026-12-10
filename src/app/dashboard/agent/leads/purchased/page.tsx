import Link from "next/link";
import { MessageCircle } from "lucide-react";
import { requireAgent } from "@/lib/auth";
import { getPurchasedLeadsForAgent, getAgentOwnContact } from "@/lib/services/leads";
import { getAgentLeadDashboard } from "@/lib/services/agentProfile";
import { getUnreadCountsByLeadPurchaseForAgent } from "@/lib/services/conversation";
import { getRefundEligibleHours } from "@/lib/settings";
import { isEligibleForRefundCategory } from "@/lib/services/purchase";
import { refundCategorySchema } from "@/lib/validators/refund";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/Button";
import { WhatsAppButton } from "@/components/WhatsAppButton";
import { RefundDecisionNote } from "@/components/RefundDecisionNote";
import { formatDate, formatDateTime } from "@/lib/format";
import {
  PROPERTY_TYPE_LABELS,
  LEAD_PURCHASE_STATUS_LABELS,
} from "@/lib/enums";
import { agentToBuyerMessage } from "@/lib/whatsapp";
import { OCCUPYING_STATUSES, MODIFIABLE_BY_LEGACY_ACTIONS } from "@/lib/services/constants";
import { AGENT_NAV_LINKS } from "../../nav";
import { markAppointmentAction } from "./actions";
import { ReleaseLeadDialog } from "./ReleaseLeadDialog";
import { RequestRefundDialog } from "./RequestRefundDialog";
import { RevealContactDialog } from "./RevealContactDialog";
import { ContactReleaseRequestCard } from "./ContactReleaseRequestCard";
import { isEvidenceStorageAvailable } from "@/lib/storage";
import type { LeadPurchaseStatus } from "@/generated/prisma/enums";

export const dynamic = "force-dynamic";

// Tarjeta «clicable» sin enlaces anidados: el nombre del lead es el enlace y su
// ::after cubre toda la tarjeta. Lo que debe responder por separado (botones,
// teléfono para copiar) se eleva con z-10; el contenedor no recibe clics, así el
// espacio vacío entre botones sigue llevando a la ficha, y sus hijos sí.
const ABOVE_CARD_LINK = "relative z-10 pointer-events-none [&>*]:pointer-events-auto";

const FILTERS: { value: string; label: string; statuses?: LeadPurchaseStatus[] }[] = [
  { value: "", label: "Todos" },
  { value: "nuevos", label: "Nuevos", statuses: ["PURCHASED"] },
  { value: "contactados", label: "Contactados", statuses: ["CONTACTED"] },
  { value: "respondieron", label: "Respondieron", statuses: ["RESPONDED"] },
  {
    value: "citas",
    label: "Citas agendadas",
    statuses: ["APPOINTMENT_SCHEDULED"],
  },
  {
    value: "devolucion_pendiente",
    label: "Devolución pendiente",
    statuses: ["REFUND_REQUESTED"],
  },
  { value: "devueltos", label: "Devueltos", statuses: ["REFUNDED"] },
];

export default async function PurchasedLeadsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const user = await requireAgent();
  const { status } = await searchParams;
  const canAttach = await isEvidenceStorageAvailable();
  const [purchases, dashboard, refundEligibleHours, unreadByLeadPurchase] = await Promise.all([
    getPurchasedLeadsForAgent(user.agentProfileId!),
    getAgentLeadDashboard(user.agentProfileId!),
    getRefundEligibleHours(),
    getUnreadCountsByLeadPurchaseForAgent(user.agentProfileId!, user.id),
  ]);

  // Solicitudes de contacto externo que esperan la respuesta del agente. Sus datos
  // propios (lo que compartiría) solo se consultan si hay alguna.
  const pendingContactRequests = purchases.filter((p) => p.contactReleaseRequests.length > 0).length;
  const ownContact = pendingContactRequests > 0 ? await getAgentOwnContact(user.agentProfileId!) : null;

  const activeFilter = FILTERS.find((f) => f.value === (status ?? "")) ?? FILTERS[0];
  const filtered = activeFilter.statuses
    ? purchases.filter((p) => activeFilter.statuses!.includes(p.status))
    : purchases;

  // Fase 1.1: ya calculamos unreadByLeadPurchase arriba para los badges por
  // fila — su suma es el mismo total que el header pediría por su cuenta,
  // así que se lo pasamos para que no repita esa consulta al montar.
  const totalUnread = Array.from(unreadByLeadPurchase.values()).reduce((a, b) => a + b, 0);

  return (
    <>
      <DashboardHeader
        userName={user.name}
        links={AGENT_NAV_LINKS}
        creditsBalance={user.agentCreditsBalance ?? undefined}
        initialUnreadCount={totalUnread}
      />
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8">
        <h1 className="text-2xl font-bold tracking-tight">Mis leads</h1>

        {pendingContactRequests > 0 && (
          <p
            role="status"
            className="mt-4 rounded-card border border-accent/40 bg-accent/5 px-4 py-3 text-sm font-medium"
          >
            {pendingContactRequests === 1
              ? "Tienes 1 solicitud de contacto externo pendiente."
              : `Tienes ${pendingContactRequests} solicitudes de contacto externo pendientes.`}{" "}
            <span className="font-normal text-muted">Respóndelas en las tarjetas de abajo.</span>
          </p>
        )}

        <div className="mt-5 grid grid-cols-3 gap-3 sm:grid-cols-6">
          <Stat label="Créditos disponibles" value={user.agentCreditsBalance ?? 0} />
          <Stat label="Leads recibidos" value={dashboard.total} />
          <Stat label="Contactados" value={dashboard.contactados} />
          <Stat label="Respondieron" value={dashboard.respondieron} />
          <Stat label="Devolución pendiente" value={dashboard.devolucionPendiente} />
          <Stat label="Devueltos" value={dashboard.devueltos} />
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <Link
              key={f.value}
              href={f.value ? `?status=${f.value}` : "?"}
              className={buttonClasses(
                activeFilter.value === f.value ? "primary" : "secondary",
                "sm",
              )}
            >
              {f.label}
            </Link>
          ))}
        </div>

        {filtered.length === 0 ? (
          <Card className="mt-6 p-8 text-center text-sm text-muted">
            {purchases.length === 0 ? (
              <>
                Todavía no compraste ningún lead.{" "}
                <Link href="/dashboard/agent/leads" className="text-accent hover:underline">
                  Ver marketplace
                </Link>
              </>
            ) : (
              "No hay leads en este filtro."
            )}
          </Card>
        ) : (
          <div className="mt-6 space-y-3">
            {filtered.map((p) => {
              const active = OCCUPYING_STATUSES.includes(p.status);
              // releaseLead ya no acepta REFUND_REQUESTED (mientras hay una
              // devolución pendiente, solo approveRefund/rejectRefund
              // pueden cambiar el status) — MODIFIABLE_BY_LEGACY_ACTIONS,
              // no OCCUPYING_STATUSES, para que el botón no aparezca
              // habilitado y después tire un error sin capturar.
              const canRelease = MODIFIABLE_BY_LEGACY_ACTIONS.includes(p.status);
              // El botón aparece si CUALQUIERA de las 3 categorías es
              // elegible (antes solo chequeaba NO_RESPONSE, de cuando el
              // motivo era fijo) — el diálogo ya deja elegir las 3.
              const canRequestRefund = refundCategorySchema.options.some((category) =>
                isEligibleForRefundCategory(category, p, refundEligibleHours),
              );
              return (
                <Card key={p.id} interactive className="relative p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs text-muted-2">
                        LEAD #{p.id.slice(0, 8).toUpperCase()}
                      </p>
                      <p className="font-semibold">
                        <Link
                          href={`/dashboard/agent/leads/purchased/${p.requestId}`}
                          className="after:absolute after:inset-0 hover:underline"
                        >
                          {p.request.contactName}
                        </Link>
                      </p>
                      <p className="text-sm text-muted">
                        Solicitó información sobre:{" "}
                        {PROPERTY_TYPE_LABELS[p.request.propertyType]} en{" "}
                        {p.request.ciudad}
                        {p.request.sector ? ` · ${p.request.sector}` : ""}
                      </p>
                      <p className="mt-1 text-xs text-muted-2">
                        {formatDate(p.purchasedAt)} · {p.creditsUsed} crédito
                        {p.creditsUsed > 1 ? "s" : ""} utilizado
                        {p.creditsUsed > 1 ? "s" : ""}
                      </p>
                    </div>
                    <Badge tone={active ? "accent" : "neutral"}>
                      {LEAD_PURCHASE_STATUS_LABELS[p.status]}
                    </Badge>
                  </div>

                  {p.status !== "REFUND_REQUESTED" && p.refundRequests[0] && (
                    <RefundDecisionNote
                      status={p.refundRequests[0].status}
                      decidedAt={p.refundRequests[0].decidedAt}
                      decisionReason={p.refundRequests[0].decisionReason}
                    />
                  )}

                  <div className={`mt-3 grid gap-1 text-sm text-muted sm:grid-cols-3 [&>*]:w-fit ${ABOVE_CARD_LINK}`}>
                    {p.contact.visible ? (
                      <>
                        <span>📞 {p.contact.phone}</span>
                        {p.contact.email && <span>✉️ {p.contact.email}</span>}
                      </>
                    ) : (
                      <span>
                        {p.contact.canReveal
                          ? "Contacto oculto hasta que lo pidas"
                          : "Contacto no disponible en este estado"}
                      </span>
                    )}
                    <span>Prefiere: {p.request.contactPreference}</span>
                  </div>

                  {p.contactReleaseRequests[0] && ownContact && (
                    <div className="relative z-10">
                      <ContactReleaseRequestCard
                        contactReleaseRequestId={p.contactReleaseRequests[0].id}
                        buyerName={p.request.contactName}
                        requestedAtLabel={formatDateTime(p.contactReleaseRequests[0].requestedAt)}
                        own={ownContact}
                      />
                    </div>
                  )}

                  <div className={`mt-4 flex flex-wrap gap-2 ${ABOVE_CARD_LINK}`}>
                    <Link
                      href={`/dashboard/agent/leads/purchased/${p.requestId}`}
                      className={buttonClasses("primary", "sm")}
                    >
                      <MessageCircle size={14} />
                      Ver conversación
                      {!!unreadByLeadPurchase.get(p.id) && (
                        <span className="rounded-control bg-white px-1.5 text-xs font-semibold text-accent">
                          {unreadByLeadPurchase.get(p.id)}{" "}
                          {unreadByLeadPurchase.get(p.id) === 1 ? "nuevo" : "nuevos"}
                        </span>
                      )}
                    </Link>
                    {p.contact.visible ? (
                      <>
                        <WhatsAppButton
                          phone={p.contact.phone}
                          defaultMessage={agentToBuyerMessage({
                            buyerName: p.request.contactName,
                            agentName: user.name,
                            propertyType: PROPERTY_TYPE_LABELS[p.request.propertyType].toLowerCase(),
                            zone: p.request.sector || p.request.ciudad,
                          })}
                        />
                        {p.contact.email && (
                          <a href={`mailto:${p.contact.email}`} className={buttonClasses("secondary", "sm")}>
                            Email
                          </a>
                        )}
                      </>
                    ) : (
                      p.contact.canReveal && <RevealContactDialog leadPurchaseId={p.id} />
                    )}
                    {(p.status === "PURCHASED" || p.status === "CONTACTED" || p.status === "RESPONDED") && (
                      <form action={markAppointmentAction.bind(null, p.id)}>
                        <button type="submit" className={buttonClasses("secondary", "sm")}>
                          Marcar cita agendada
                        </button>
                      </form>
                    )}
                    {canRelease && <ReleaseLeadDialog leadPurchaseId={p.id} />}
                    {canRequestRefund && (
                      <RequestRefundDialog
                        leadPurchaseId={p.id}
                        canAttach={canAttach}
                      />
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </main>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <Card className="p-3 text-center">
      <p className="text-xl font-bold">{value}</p>
      <p className="mt-1 text-xs text-muted">{label}</p>
    </Card>
  );
}
