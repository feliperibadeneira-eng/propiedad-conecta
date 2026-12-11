import { requireAgent } from "@/lib/auth";
import {
  findOwnPurchaseByRequestCode,
  getAvailableRequestsForAgent,
  type AgentMatchProfile,
} from "@/lib/services/leads";
import { parseAgentLeadQuery, LEAD_SORT_LABELS } from "@/lib/agentLeadFilters";
import { requestCode } from "@/lib/requestCode";
import { DashboardHeader } from "@/components/DashboardHeader";
import { LeadCard } from "@/components/LeadCard";
import { Card } from "@/components/ui/Card";
import Link from "next/link";
import { inputBase } from "@/components/ui/Field";
import { NumberFilter, SelectFilter, TextFilter } from "@/components/FilterFields";
import { buttonClasses } from "@/components/ui/Button";
import { OPERATION_TYPE_LABELS, PROPERTY_TYPE_LABELS } from "@/lib/enums";
import { AGENT_NAV_LINKS } from "../nav";

export const dynamic = "force-dynamic";

export default async function AgentLeadsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireAgent();
  const sp = await searchParams;

  // Solo valores válidos: lo que alguien invente en la dirección se ignora.
  const { filters, sort, codeText, invalidCode } = parseAgentLeadQuery(sp);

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

  // Un código con mala forma no busca nada: se avisa en lugar de mostrar todo el listado.
  const requests = invalidCode
    ? []
    : await getAvailableRequestsForAgent(user.agentProfileId!, agentMatchProfile, filters, sort);

  // Si buscó un código y no hay resultado, puede ser que ya la tenga desbloqueada.
  const ownPurchase =
    filters.code && requests.length === 0
      ? await findOwnPurchaseByRequestCode(user.agentProfileId!, filters.code)
      : null;

  return (
    <>
      <DashboardHeader
        userName={user.name}
        links={AGENT_NAV_LINKS}
        creditsBalance={user.agentCreditsBalance ?? undefined}
      />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <h1 className="text-2xl font-bold tracking-tight">
          Marketplace de solicitudes
        </h1>
        <p className="mt-1 text-sm text-muted">
          {requests.length === 1
            ? "1 solicitud disponible para desbloquear."
            : `${requests.length} solicitudes disponibles para desbloquear.`}
        </p>

        <Card className="mt-5 p-4">
          <form className="flex flex-wrap items-end gap-3" method="get">
            <SelectFilter name="operationType" label="Operación" options={OPERATION_TYPE_LABELS} value={sp.operationType} />
            <SelectFilter name="propertyType" label="Tipo" options={PROPERTY_TYPE_LABELS} value={sp.propertyType} />
            <TextFilter
              name="codigo"
              label="Código de solicitud"
              value={codeText}
              placeholder="Ej.: A0C84289"
            />
            <TextFilter name="ciudad" label="Ciudad" value={sp.ciudad} />
            <TextFilter name="sector" label="Sector" value={sp.sector} />
            <NumberFilter name="bedrooms" label="Habitaciones mín." value={sp.bedrooms} />
            <label className="text-sm">
              <span className="mb-1.5 block font-medium">Ordenar por</span>
              <select name="sort" defaultValue={sort} className={inputBase}>
                {Object.entries(LEAD_SORT_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className={buttonClasses("primary", "sm")}>
              Filtrar
            </button>
          </form>
        </Card>

        {requests.length === 0 ? (
          <Card className="mt-6 p-8 text-center text-sm text-muted">
            {invalidCode ? (
              <>
                Ese código no es válido. Tiene 8 letras y números, por ejemplo{" "}
                <strong>A0C84289</strong>.
              </>
            ) : ownPurchase ? (
              <>
                Ya desbloqueaste la solicitud #{requestCode(ownPurchase.requestId)}: la encuentras en{" "}
                <Link
                  href={`/dashboard/agent/leads/purchased/${ownPurchase.requestId}`}
                  className="font-medium text-accent hover:underline"
                >
                  Mis leads
                </Link>
                .
              </>
            ) : filters.code ? (
              <>
                No encontramos una solicitud disponible con el código{" "}
                <strong>{filters.code.toUpperCase()}</strong>. Revisa que esté bien escrito; puede que
                ya no esté disponible.
              </>
            ) : (
              "No hay solicitudes disponibles con esos filtros."
            )}
          </Card>
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {requests.map((r) => (
              <LeadCard
                key={r.id}
                id={r.id}
                propertyType={r.propertyType}
                ciudad={r.ciudad}
                sector={r.sector}
                priceMin={r.priceMin}
                priceMax={r.priceMax}
                bedrooms={r.bedrooms}
                minSquareMeters={r.minSquareMeters}
                parkingSpots={r.parkingSpots}
                createdAt={r.createdAt}
                matchScore={r.matchScore}
                unlockCost={r.unlockCost}
                trustSignals={r.trustSignals}
                personalBlurb={r.searchReason || r.occupation}
              />
            ))}
          </div>
        )}
      </main>
    </>
  );
}
