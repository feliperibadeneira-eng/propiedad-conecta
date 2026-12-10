import { notFound } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { requireAgent } from "@/lib/auth";
import { getPurchasedLeadDetail, getAgentOwnContact } from "@/lib/services/leads";
import { listAgentProperties } from "@/lib/services/properties";
import { listSharedPropertiesForAgent } from "@/lib/services/propertyShares";
import { getRefundEligibleHours } from "@/lib/settings";
import { isEligibleForRefundCategory } from "@/lib/services/purchase";
import { refundCategorySchema } from "@/lib/validators/refund";
import { listMessagesForAgent, ConversationError } from "@/lib/services/conversation";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/Button";
import { WhatsAppButton } from "@/components/WhatsAppButton";
import { formatDate, formatDateTime, formatUSD } from "@/lib/format";
import { refundWaitEndsAt } from "@/lib/refundEligibility";
import {
  PROPERTY_TYPE_LABELS,
  LEAD_PURCHASE_STATUS_LABELS,
  REFUND_CATEGORY_LABELS,
  REFUND_REQUEST_STATUS_LABELS,
} from "@/lib/enums";
import { agentToBuyerMessage } from "@/lib/whatsapp";
import { OCCUPYING_STATUSES, MODIFIABLE_BY_LEGACY_ACTIONS } from "@/lib/services/constants";
import { AGENT_NAV_LINKS } from "../../../nav";
import { markAppointmentAction } from "../actions";
import { SharePropertyButton } from "./SharePropertyButton";
import { ReleaseLeadDialog } from "../ReleaseLeadDialog";
import { RequestRefundDialog } from "../RequestRefundDialog";
import { RevealContactDialog } from "../RevealContactDialog";
import { ContactReleaseRequestCard } from "../ContactReleaseRequestCard";
import { ChatPanel } from "./ChatPanel";
import { chatClosedReason } from "@/lib/chatStatus";
import { listEvidenceForAgent, occupiesQuota } from "@/lib/services/evidence";
import { isEvidenceStorageAvailable } from "@/lib/storage";
import { buildAgentGreeting } from "@/lib/chatSuggestion";
import { RefundDecisionNote } from "@/components/RefundDecisionNote";
import { EvidenceList } from "@/components/EvidenceList";
import { EvidenceUploader } from "@/components/EvidenceUploader";
import { REFUND_PHOTO_CONTACT_RULE } from "@/lib/photoContactNotice";

export const dynamic = "force-dynamic";

export default async function PurchasedLeadDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: requestId } = await params;
  const user = await requireAgent();
  // Viene de la sesión (requireAgent() arriba) — no se vuelve a pedir el
  // AgentProfile por id.
  const creditsBalance = user.agentCreditsBalance ?? 0;
  const [purchase, refundEligibleHours] = await Promise.all([
    getPurchasedLeadDetail(user.agentProfileId!, requestId),
    getRefundEligibleHours(),
  ]);
  if (!purchase) notFound();

  const pendingContactRequest = purchase.contactReleaseRequests[0] ?? null;
  const [myProperties, sharedProperties, refundRequests, ownContact] = await Promise.all([
    listAgentProperties(user.agentProfileId!),
    listSharedPropertiesForAgent(user.agentProfileId!, purchase.id),
    listEvidenceForAgent(user.agentProfileId!, purchase.id),
    pendingContactRequest ? getAgentOwnContact(user.agentProfileId!) : Promise.resolve(null),
  ]);
  const canUpload = await isEvidenceStorageAvailable();
  // El límite de tamaño es del caso: suman todas sus solicitudes.
  const caseBytes = refundRequests
    .flatMap((r) => r.evidenceFiles)
    .filter((f) => occupiesQuota(f))
    .reduce((sum, f) => sum + f.sizeBytes, 0);
  const availableProperties = myProperties.filter((p) => p.status === "DISPONIBLE");
  const sharedPropertyIds = new Set(sharedProperties.map((s) => s.propertyId));

  // LeadPurchase creados por purchaseWithCredits() siempre traen su
  // Conversation (ver PR #16, misma transacción) — esto solo protege datos
  // legacy anteriores a ese cambio, no el camino normal.
  let initialMessages: Awaited<ReturnType<typeof listMessagesForAgent>>["messages"] | null = null;
  try {
    const page = await listMessagesForAgent(user.agentProfileId!, purchase.id);
    initialMessages = page.messages;
  } catch (e) {
    if (!(e instanceof ConversationError)) throw e;
  }

  const active = OCCUPYING_STATUSES.includes(purchase.status);
  // Con el chat cerrado (devolución pendiente, lead devuelto o liberado) tampoco
  // se pueden enviar propiedades: «Enviar» deja un mensaje en el chat.
  const chatClosed = chatClosedReason(purchase.status);
  // Con la conversación vacía y abierta, la barra trae un saludo que el agente puede
  // enviar, cambiar o borrar.
  const suggestedMessage =
    initialMessages !== null && initialMessages.length === 0 && !chatClosed
      ? buildAgentGreeting({
          agentFullName: user.name,
          operationType: purchase.request.operationType,
          propertyType: purchase.request.propertyType,
          sector: purchase.request.sector,
          ciudad: purchase.request.ciudad,
        })
      : null;
  // Ver comentario equivalente en ../page.tsx: releaseLead ya no acepta
  // REFUND_REQUESTED, así que el botón se gatea con
  // MODIFIABLE_BY_LEGACY_ACTIONS, no con OCCUPYING_STATUSES.
  const canRelease = MODIFIABLE_BY_LEGACY_ACTIONS.includes(purchase.status);
  // El botón aparece si CUALQUIERA de las 3 categorías es elegible (antes
  // solo chequeaba NO_RESPONSE, de cuando el motivo era fijo) — el diálogo
  // ya deja elegir las 3.
  const canRequestRefund = refundCategorySchema.options.some((category) =>
    isEligibleForRefundCategory(category, purchase, refundEligibleHours),
  );

  return (
    <>
      <DashboardHeader
        userName={user.name}
        links={AGENT_NAV_LINKS}
        creditsBalance={creditsBalance}
      />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">
        <p className="text-xs text-muted-2">
          LEAD #{purchase.id.slice(0, 8).toUpperCase()}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight">
            {purchase.request.contactName}
          </h1>
          <Badge tone={active ? "accent" : "neutral"}>
            {LEAD_PURCHASE_STATUS_LABELS[purchase.status]}
          </Badge>
        </div>
        <p className="mt-1 text-sm text-muted">
          Solicitó información sobre:{" "}
          {PROPERTY_TYPE_LABELS[purchase.request.propertyType]} en{" "}
          {purchase.request.ciudad}
          {purchase.request.sector ? ` · ${purchase.request.sector}` : ""}
        </p>

        <Card className="mt-5 grid gap-4 p-6 sm:grid-cols-2">
          {purchase.contact.visible ? (
            <>
              <Info label="Teléfono / WhatsApp" value={purchase.contact.phone} />
              {purchase.contact.email && <Info label="Email" value={purchase.contact.email} />}
            </>
          ) : (
            <Info
              label="Contacto"
              value={
                purchase.contact.canReveal
                  ? "Oculto hasta que lo pidas"
                  : "No disponible en este estado"
              }
            />
          )}
          <Info label="Fecha de solicitud" value={formatDate(purchase.purchasedAt)} />
          <Info
            label="Crédito utilizado"
            value={`${purchase.creditsUsed} crédito${purchase.creditsUsed > 1 ? "s" : ""}`}
          />
        </Card>

        {pendingContactRequest && ownContact && (
          <ContactReleaseRequestCard
            contactReleaseRequestId={pendingContactRequest.id}
            buyerName={purchase.request.contactName}
            requestedAtLabel={formatDateTime(pendingContactRequest.requestedAt)}
            own={ownContact}
          />
        )}

        {(purchase.request.occupation ||
          purchase.request.searchReason ||
          purchase.request.additionalNotes) && (
          <Card className="mt-5 p-6">
            <h2 className="font-semibold">Sobre el solicitante</h2>
            <div className="mt-3 space-y-2 text-sm text-muted">
              {purchase.request.occupation && <p>💼 {purchase.request.occupation}</p>}
              {purchase.request.searchReason && <p>🔎 {purchase.request.searchReason}</p>}
              {purchase.request.additionalNotes && <p>📝 {purchase.request.additionalNotes}</p>}
            </div>
          </Card>
        )}

        <div className="mt-5 flex flex-wrap gap-2">
          {purchase.contact.visible ? (
            <>
              <WhatsAppButton
                phone={purchase.contact.phone}
                defaultMessage={agentToBuyerMessage({
                  buyerName: purchase.request.contactName,
                  agentName: user.name,
                  propertyType: PROPERTY_TYPE_LABELS[purchase.request.propertyType].toLowerCase(),
                  zone: purchase.request.sector || purchase.request.ciudad,
                })}
              />
              {purchase.contact.email && (
                <a href={`mailto:${purchase.contact.email}`} className={buttonClasses("secondary", "sm")}>
                  Email
                </a>
              )}
            </>
          ) : (
            purchase.contact.canReveal && <RevealContactDialog leadPurchaseId={purchase.id} />
          )}
          {(purchase.status === "PURCHASED" ||
            purchase.status === "CONTACTED" ||
            purchase.status === "RESPONDED") && (
            <form action={markAppointmentAction.bind(null, purchase.id)}>
              <button type="submit" className={buttonClasses("secondary", "sm")}>
                Marcar cita agendada
              </button>
            </form>
          )}
          {canRelease && <ReleaseLeadDialog leadPurchaseId={purchase.id} />}
        </div>

        <ChatPanel
          leadPurchaseId={purchase.id}
          currentUserId={user.id}
          initialMessages={initialMessages}
          chatClosed={chatClosed}
          suggestedMessage={suggestedMessage}
        />

        <Card className="mt-6 p-6">
          <h2 className="font-semibold">Tus propiedades</h2>
          <p className="mt-1 text-sm text-muted">
            Comparte una propiedad disponible con este comprador. Solo tú la ves hasta que la
            envías.
          </p>
          {chatClosed && (
            <p className="mt-2 text-sm text-muted-2">
              No puedes enviar propiedades mientras el chat esté cerrado.
            </p>
          )}
          {availableProperties.length === 0 ? (
            <p className="mt-4 text-sm text-muted-2">
              No tienes propiedades disponibles para compartir ahora mismo.
            </p>
          ) : (
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {availableProperties.map((p) => {
                const alreadyShared = sharedPropertyIds.has(p.id);
                return (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-3 rounded-card border border-border p-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{p.title}</p>
                      <p className="text-xs text-muted-2">{formatUSD(p.price)}</p>
                    </div>
                    {alreadyShared ? (
                      <Badge tone="success">Compartida</Badge>
                    ) : chatClosed ? (
                      <span className="text-xs text-muted-2">No disponible</span>
                    ) : (
                      <SharePropertyButton leadPurchaseId={purchase.id} propertyId={p.id} />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card className="mt-6 p-6">
          <div className="flex items-center gap-2">
            <ShieldCheck size={18} className="text-accent" />
            <h2 className="font-semibold">Protección del lead</h2>
          </div>
          <p className="mt-2 text-sm text-muted">
            Si el usuario no responde después de tus intentos de contacto,
            puedes solicitar la devolución del crédito utilizado para este
            lead. La garantía únicamente cubre que el usuario no haya
            respondido — no garantiza que comprará, agendará una visita o
            cerrará una venta. {REFUND_PHOTO_CONTACT_RULE}
          </p>
          {purchase.status === "REFUND_REQUESTED" ? (
            <p className="mt-4 text-sm text-muted-2">
              Ya solicitaste la devolución de este lead. Está pendiente de
              revisión por un administrador.
            </p>
          ) : purchase.status === "REFUNDED" ? (
            <p className="mt-4 text-sm text-success">
              Este lead ya fue devuelto: recuperaste el crédito.
            </p>
          ) : canRequestRefund ? (
            <div className="mt-4">
              <RequestRefundDialog leadPurchaseId={purchase.id} canAttach={canUpload} />
            </div>
          ) : purchase.status === "CONTACTED" ? (
            <p className="mt-4 text-sm text-muted-2">
              {purchase.contactedAt ? (
                <>
                  Podrás solicitar la devolución a partir del{" "}
                  {formatDateTime(refundWaitEndsAt(purchase.contactedAt, refundEligibleHours))} (
                  {refundEligibleHours}h después de tu primer mensaje), si el usuario no responde.
                </>
              ) : (
                <>
                  Vas a poder solicitar la devolución {refundEligibleHours}h después de tu primer
                  mensaje, si el usuario no responde.
                </>
              )}
            </p>
          ) : (
            <p className="mt-4 text-sm text-muted-2">
              Escríbele al comprador por el chat: el plazo para pedir la devolución, si no
              responde, cuenta desde tu primer mensaje.
            </p>
          )}
        </Card>

        {refundRequests.length > 0 && (
          <Card className="mt-6 p-6">
            <h2 className="font-semibold">Devoluciones de este lead</h2>
            {refundRequests.map((r) => {
              const stored = r.evidenceFiles.filter((f) => occupiesQuota(f));
              return (
                <div key={r.id} className="mt-4 border-t border-border pt-4">
                  <p className="text-sm">
                    {REFUND_CATEGORY_LABELS[r.category]} · {formatDate(r.requestedAt)} ·{" "}
                    {REFUND_REQUEST_STATUS_LABELS[r.status]}
                  </p>
                  <RefundDecisionNote
                    status={r.status}
                    decidedAt={r.decidedAt}
                    decisionReason={r.decisionReason}
                  />
                  <EvidenceList files={r.evidenceFiles} />
                  {r.status === "PENDING" &&
                    (canUpload ? (
                      <EvidenceUploader
                        refundRequestId={r.id}
                        usedFiles={stored.length}
                        usedBytes={caseBytes}
                      />
                    ) : (
                      <p className="mt-3 text-sm text-muted-2">
                        La carga de archivos todavía no está disponible.
                      </p>
                    ))}
                </div>
              );
            })}
          </Card>
        )}
      </main>
    </>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-muted-2">{label}</p>
      <p className="mt-0.5 text-sm font-medium">{value}</p>
    </div>
  );
}
