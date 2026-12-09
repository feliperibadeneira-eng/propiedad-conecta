import { requireAdmin } from "@/lib/auth";
import { listLeadPurchases } from "@/lib/services/admin";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Table, TableHead } from "@/components/ui/Table";
import { formatDate } from "@/lib/format";
import { LEAD_PURCHASE_STATUS_LABELS, PROPERTY_TYPE_LABELS } from "@/lib/enums";
import { adminNavLinks } from "../nav";

export const dynamic = "force-dynamic";

export default async function AdminLeadsPage() {
  const user = await requireAdmin();
  const purchases = await listLeadPurchases();

  return (
    <>
      <DashboardHeader userName={user.name} links={await adminNavLinks()} />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
        <h1 className="text-2xl font-bold tracking-tight">Leads vendidos</h1>
        <>
          <Table className="mt-5 min-w-[720px]">
            <TableHead>
              <tr>
                <th className="pb-2">Buyer</th>
                <th className="pb-2">Agente</th>
                <th className="pb-2">Solicitud</th>
                <th className="pb-2">Crédito</th>
                <th className="pb-2">Fecha</th>
                <th className="pb-2">Estado</th>
              </tr>
            </TableHead>
            <tbody>
              {purchases.map((p) => (
                <tr key={p.id} className="border-t border-border">
                  <td className="py-2.5">{p.request.buyer.user.name}</td>
                  <td className="py-2.5">{p.agent.user.name}</td>
                  <td className="py-2.5">
                    {PROPERTY_TYPE_LABELS[p.request.propertyType]} en {p.request.ciudad}
                  </td>
                  <td className="py-2.5">{p.creditsUsed}</td>
                  <td className="py-2.5">{formatDate(p.purchasedAt)}</td>
                  <td className="py-2.5">
                    <Badge tone="neutral">{LEAD_PURCHASE_STATUS_LABELS[p.status]}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          {purchases.length === 0 && (
            <Card className="mt-4 p-8 text-center text-sm text-muted">
              Todavía no hay leads vendidos.
            </Card>
          )}
        </>
      </main>
    </>
  );
}
