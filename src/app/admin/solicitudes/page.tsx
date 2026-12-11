import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { ADMIN_REQUEST_SORT_LABELS, parseAdminRequestFilters } from "@/lib/adminRequestFilters";
import { listAllRequests } from "@/lib/services/admin";
import { isEligibleForReactivation } from "@/lib/services/purchase";
import { getReactivationHours } from "@/lib/settings";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { inputBase } from "@/components/ui/Field";
import { NumberFilter, SelectFilter, TextFilter } from "@/components/FilterFields";
import { buttonClasses } from "@/components/ui/Button";
import { formatUSD, formatDate } from "@/lib/format";
import {
  OPERATION_TYPE_LABELS,
  PROPERTY_TYPE_LABELS,
  REQUEST_STATUS_LABELS,
  LEAD_PURCHASE_STATUS_LABELS,
} from "@/lib/enums";
import { requestCode } from "@/lib/requestCode";
import { adminNavLinks } from "../nav";
import { adminSetStatusAction, adminReactivateAction } from "./actions";
import type { RequestStatus } from "@/generated/prisma/enums";

export const dynamic = "force-dynamic";

export default async function AdminRequestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAdmin();
  // Los filtros se leen con una lista de valores permitidos: un «Todos» (cadena vacía)
  // o un valor inventado en la URL se ignoran en vez de romper la página.
  const filters = parseAdminRequestFilters(await searchParams);
  const requests = await listAllRequests(filters);
  const reactivationHours = await getReactivationHours();

  return (
    <>
      <DashboardHeader userName={user.name} links={await adminNavLinks()} />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <h1 className="text-2xl font-bold tracking-tight">Solicitudes</h1>

        <p className="mt-1 text-sm text-muted">
          {requests.length === 1 ? "1 solicitud" : `${requests.length} solicitudes`}
          {" "}con estos filtros.
        </p>

        <Card className="mt-4 p-4">
          <form className="flex flex-wrap items-end gap-3" method="get">
            <TextFilter
              name="search"
              label="Buscar"
              value={filters.search}
              placeholder="Nombre, correo, teléfono o código"
            />
            <SelectFilter name="status" label="Estado" options={REQUEST_STATUS_LABELS} value={filters.status} />
            <SelectFilter
              name="operationType"
              label="Operación"
              options={OPERATION_TYPE_LABELS}
              value={filters.operationType}
            />
            <SelectFilter name="propertyType" label="Tipo" options={PROPERTY_TYPE_LABELS} value={filters.propertyType} />
            <TextFilter name="ciudad" label="Ciudad" value={filters.ciudad} />
            <TextFilter name="sector" label="Sector" value={filters.sector} />
            <NumberFilter name="bedrooms" label="Habitaciones mín." value={filters.bedrooms?.toString()} />
            <label className="text-sm">
              <span className="mb-1.5 block font-medium">Ordenar por</span>
              <select name="sort" defaultValue={filters.sort} className={inputBase}>
                {Object.entries(ADMIN_REQUEST_SORT_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className={buttonClasses("primary", "sm")}>
              Filtrar
            </button>
            <Link href="/admin/solicitudes" className={buttonClasses("ghost", "sm")}>
              Limpiar
            </Link>
          </form>
        </Card>

        {requests.length === 0 && (
          <Card className="mt-5 p-8 text-center text-sm text-muted">
            No hay solicitudes con esos filtros.
          </Card>
        )}

        <div className="mt-5 space-y-3">
          {requests.map((r) => (
            <Card key={r.id} className="p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs text-muted-2">SOLICITUD #{requestCode(r.id)}</p>
                  <p className="font-semibold">
                    {PROPERTY_TYPE_LABELS[r.propertyType]} en {r.ciudad}
                    {r.sector ? ` · ${r.sector}` : ""}
                  </p>
                  <p className="text-sm text-muted">
                    {r.buyer.user.name} · {formatUSD(r.priceMin)}–{formatUSD(r.priceMax)} ·{" "}
                    {formatDate(r.createdAt)} · {r.connectedAgents}/{r.maxAgents} agentes
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone="accent">{REQUEST_STATUS_LABELS[r.status]}</Badge>
                  {r.status !== "CERRADA" && (
                    <form action={adminSetStatusAction.bind(null, r.id, "CERRADA" as RequestStatus)}>
                      <button type="submit" className={buttonClasses("secondary", "sm")}>
                        Cerrar
                      </button>
                    </form>
                  )}
                  {r.status === "PAUSADA" && (
                    <form action={adminSetStatusAction.bind(null, r.id, "BUSCANDO" as RequestStatus)}>
                      <button type="submit" className={buttonClasses("secondary", "sm")}>
                        Reanudar
                      </button>
                    </form>
                  )}
                </div>
              </div>

              {r.purchases.length > 0 && (
                <div className="mt-3 space-y-1.5 border-t border-border pt-3">
                  {r.purchases.map((p) => {
                    const eligible = isEligibleForReactivation(p, reactivationHours);
                    return (
                      <div key={p.id} className="flex items-center justify-between text-sm">
                        <span className="text-muted">
                          {LEAD_PURCHASE_STATUS_LABELS[p.status]} · comprado{" "}
                          {formatDate(p.purchasedAt)}
                        </span>
                        {eligible && (
                          <form action={adminReactivateAction.bind(null, p.id)}>
                            <button type="submit" className={buttonClasses("secondary", "sm")}>
                              Reactivar
                            </button>
                          </form>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          ))}
        </div>
      </main>
    </>
  );
}
