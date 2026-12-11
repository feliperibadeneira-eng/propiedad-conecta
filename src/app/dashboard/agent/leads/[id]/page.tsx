import Link from "next/link";
import { notFound } from "next/navigation";
import { Check } from "lucide-react";
import { requireAgent } from "@/lib/auth";
import { getRequestForAgentDetail, type AgentMatchProfile } from "@/lib/services/leads";
import { getAgentPropertyDetail } from "@/lib/services/properties";
import { logEvent } from "@/lib/services/analytics";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/Button";
import { formatUSD, formatDate, formatRelativeTime } from "@/lib/format";
import {
  PROPERTY_TYPE_LABELS,
  OPERATION_TYPE_LABELS,
  formatFeatureBadge,
} from "@/lib/enums";
import { matchLabel } from "@/lib/services/matching";
import {
  calculatePropertyMatchScore,
  explainPropertyMatch,
  passesHardGates,
  propertyMatchLabel,
} from "@/lib/services/propertyMatching";
import { MatchReasons } from "@/components/MatchReasons";
import { requestCode } from "@/lib/requestCode";
import { AGENT_NAV_LINKS } from "../../nav";
import { UnlockDialog } from "./UnlockDialog";

export const dynamic = "force-dynamic";

export default async function AgentLeadDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ propertyId?: string }>;
}) {
  const { id } = await params;
  const { propertyId } = await searchParams;
  const user = await requireAgent();

  // Viene de la sesión (requireAgent() arriba) — no se vuelve a pedir el
  // AgentProfile por id.
  const agentMatchProfile: AgentMatchProfile =
    user.agentWorkAreas != null && user.agentPropertyTypes != null && user.agentCreditsBalance != null
      ? {
          workAreas: user.agentWorkAreas,
          propertyTypes: user.agentPropertyTypes,
          creditsBalance: user.agentCreditsBalance,
        }
      : null;

  const request = await getRequestForAgentDetail(user.agentProfileId!, agentMatchProfile, id);
  if (!request) notFound();

  // Solo para mostrar el nombre de la propiedad en pantalla — NO es la
  // validación real (esa ocurre dentro de purchaseWithCredits, dentro de
  // la misma transacción del cobro). Si propertyId viene inválido/ajeno,
  // esta búsqueda simplemente no encuentra nada y no se muestra la tarjeta
  // contextual, pero el valor original igual se propaga a UnlockDialog sin
  // modificarlo: un propertyId inválido debe rechazar el desbloqueo, nunca
  // degradarse en silencio a "sin propiedad".
  const originProperty = propertyId
    ? await getAgentPropertyDetail(user.agentProfileId!, propertyId)
    : null;

  // Si llegó desde «Solicitudes compatibles» de una de sus propiedades, lo que le sirve
  // es qué tanto encaja ESA propiedad (no el puntaje de su perfil general). Si la
  // propiedad no es del mismo tipo, operación y ciudad, no hay nada que comparar.
  const propertyMatch =
    originProperty && passesHardGates(originProperty, request)
      ? {
          score: calculatePropertyMatchScore(originProperty, request),
          reasons: explainPropertyMatch(originProperty, request),
        }
      : null;

  await logEvent("lead_viewed", {
    userId: user.id,
    requestId: request.id,
    agentId: user.agentProfileId!,
  });

  return (
    <>
      <DashboardHeader
        userName={user.name}
        links={AGENT_NAV_LINKS}
        creditsBalance={request.agentCreditsBalance}
      />
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight">
            {PROPERTY_TYPE_LABELS[request.propertyType]} en {request.ciudad}
          </h1>
          {propertyMatch ? (
            // "pts", nunca "%": es un ranking de compatibilidad, no una probabilidad.
            <Badge tone="accent">
              {propertyMatch.score} pts · {propertyMatchLabel(propertyMatch.score)}
            </Badge>
          ) : (
            <Badge tone="accent">
              {request.matchScore}% · {matchLabel(request.matchScore)}
            </Badge>
          )}
        </div>
        <p className="mt-1 text-sm text-muted-2">
          Solicitud #{requestCode(request.id)} · Publicado {formatRelativeTime(request.createdAt)}
        </p>

        {originProperty && (
          <Card className="mt-5 border-accent/30 bg-accent/5 p-4 text-sm">
            Vas a contactar por tu propiedad: <strong>{originProperty.title}</strong>
            {propertyMatch && <MatchReasons reasons={propertyMatch.reasons} />}
          </Card>
        )}

        <Card className="mt-5 grid gap-4 p-6 sm:grid-cols-2">
          <Info label="Operación" value={OPERATION_TYPE_LABELS[request.operationType]} />
          <Info
            label="Ubicación"
            value={[request.provincia, request.ciudad, request.sector].filter(Boolean).join(" · ")}
          />
          <Info label="Presupuesto" value={`${formatUSD(request.priceMin)} – ${formatUSD(request.priceMax)}`} />
          <Info label="Cupos disponibles" value={`${request.availableSlots} / ${request.maxAgents}`} />
          {request.bedrooms != null && <Info label="Habitaciones" value={String(request.bedrooms)} />}
          {request.bathrooms != null && <Info label="Baños" value={String(request.bathrooms)} />}
          {request.minSquareMeters != null && (
            <Info label="Metros cuadrados mínimos" value={`${request.minSquareMeters} m²`} />
          )}
          {request.parkingSpots != null && (
            <Info label="Parqueaderos" value={String(request.parkingSpots)} />
          )}
          {request.moveInDate && (
            <Info label="Fecha aproximada" value={formatDate(request.moveInDate)} />
          )}
        </Card>

        {request.features.length > 0 && (
          <Card className="mt-5 p-6">
            <h2 className="font-semibold">Características adicionales</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {request.features.map((f) => (
                <Badge key={f.id} tone="neutral">
                  {formatFeatureBadge(f.key, f.value)}
                </Badge>
              ))}
            </div>
          </Card>
        )}

        {(request.occupation || request.searchReason || request.additionalNotes) && (
          <Card className="mt-5 p-6">
            <h2 className="font-semibold">Información de la solicitud</h2>
            <div className="mt-3 space-y-2 text-sm text-muted">
              {request.occupation && <p>💼 {request.occupation}</p>}
              {request.searchReason && <p>🔎 {request.searchReason}</p>}
              {request.additionalNotes && <p>📝 {request.additionalNotes}</p>}
            </div>
          </Card>
        )}

        {request.trustSignals.length > 0 && (
          <Card className="mt-5 p-6">
            <h2 className="font-semibold">Señales de confianza</h2>
            <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
              {request.trustSignals.map((s) => (
                <span key={s.key} className="flex items-center gap-1.5 text-sm text-accent-2">
                  <Check size={14} /> {s.label}
                </span>
              ))}
            </div>
          </Card>
        )}

        <Card className="mt-5 border-dashed p-6 text-center text-sm text-muted">
          El nombre, teléfono y email del interesado permanecen ocultos
          hasta que desbloquees el contacto.
        </Card>

        <div className="mt-6">
          {request.alreadyPurchasedByThisAgent ? (
            <p className="text-center text-sm text-muted">
              Ya compraste el contacto de esta solicitud.{" "}
              <Link href="/dashboard/agent/leads/purchased" className="text-accent hover:underline">
                Ver en Mis leads
              </Link>
            </p>
          ) : !request.isPurchasable ? (
            <p className="text-center text-sm text-muted">
              Esta solicitud ya no está disponible.
            </p>
          ) : request.agentCreditsBalance < request.unlockCost ? (
            <Card className="p-6 text-center">
              <p className="font-semibold text-danger">
                No tienes suficientes créditos
              </p>
              <p className="mt-1 text-sm text-muted">
                Esta solicitud requiere {request.unlockCost} créditos. Tienes{" "}
                {request.agentCreditsBalance} créditos.
              </p>
              <Link
                href="/dashboard/agent/creditos"
                className={buttonClasses("primary", "md", "mt-4")}
              >
                Comprar créditos
              </Link>
            </Card>
          ) : (
            <UnlockDialog
              requestId={request.id}
              propertyId={propertyId}
              creditsBalance={request.agentCreditsBalance}
              unlockCost={request.unlockCost}
            />
          )}
        </div>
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
