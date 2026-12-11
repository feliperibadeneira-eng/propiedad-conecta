import { requestCode } from "@/lib/requestCode";
import { Fragment } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import {
  AdminCaseError,
  encodeCaseCursor,
  getRefundCaseForAdmin,
  parseCaseCursor,
} from "@/lib/services/adminCases";
import { DashboardHeader } from "@/components/DashboardHeader";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { formatDateTime, formatUSD } from "@/lib/format";
import {
  CONTACT_METHOD_LABELS,
  CONTACT_PREFERENCE_LABELS,
  CONTACT_REVEAL_DIRECTION_LABELS,
  CONTACT_REVEAL_PATH_LABELS,
  LEAD_PURCHASE_STATUS_LABELS,
  PROPERTY_TYPE_LABELS,
  REFUND_CATEGORY_LABELS,
  REFUND_REQUEST_STATUS_LABELS,
} from "@/lib/enums";
import { adminNavLinks } from "../../nav";
import { SharedPhotosForCase } from "./SharedPhotosForCase";
import { CaseTimeline } from "./CaseTimeline";

// Cada visita se registra en la auditoría: nunca debe servirse desde una caché.
export const dynamic = "force-dynamic";

const STATUS_TONE = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "neutral",
} as const;

const ROLE_LABELS: Record<string, string> = {
  AGENT: "Agente",
  BUYER: "Usuario",
  ADMIN: "Administración",
};

function leadStatusLabel(value: string): string {
  return (LEAD_PURCHASE_STATUS_LABELS as Record<string, string>)[value] ?? value;
}

// Separa lo anterior de lo posterior a la solicitud de devolución. Es solo una
// referencia visual: no es un mensaje y no se guarda nada.
function RefundMarker({ requestedAt, messagesAfter }: { requestedAt: Date; messagesAfter: number }) {
  return (
    <div role="separator" className="my-1 flex items-center gap-3 text-xs font-medium text-warning">
      <span className="h-px flex-1 bg-warning/40" />
      <span className="text-center">
        Aquí se solicitó la devolución · {formatDateTime(requestedAt)} ·{" "}
        {messagesAfter === 0
          ? "no hay mensajes posteriores"
          : messagesAfter === 1
            ? "1 mensaje posterior"
            : `${messagesAfter} mensajes posteriores`}
      </span>
      <span className="h-px flex-1 bg-warning/40" />
    </div>
  );
}

export default async function AdminRefundCasePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ antes?: string }>;
}) {
  const [{ id }, { antes }] = await Promise.all([params, searchParams]);
  const user = await requireAdmin();

  let cursor;
  try {
    cursor = parseCaseCursor(antes);
  } catch (e) {
    if (e instanceof AdminCaseError) notFound();
    throw e;
  }

  // El servicio vuelve a comprobar el rol, entrega solo lo de este caso y
  // registra el acceso en la misma transacción.
  let data;
  try {
    data = await getRefundCaseForAdmin({ adminUserId: user.id, refundRequestId: id, cursor });
  } catch (e) {
    if (e instanceof AdminCaseError) notFound();
    throw e;
  }

  const { refund, lead } = data;
  const backHref = `/admin/devoluciones#devolucion-${refund.id}`;

  return (
    <>
      <DashboardHeader userName={user.name} links={await adminNavLinks()} />
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8">
        <Link href={backHref} className="text-sm text-accent hover:underline">
          ← Volver a la solicitud
        </Link>
        <h1 className="mt-3 text-2xl font-bold tracking-tight">
          Caso de devolución · Lead #{lead.id.slice(0, 8).toUpperCase()}
        </h1>
        <p className="mt-1 text-xs text-muted-2">SOLICITUD #{requestCode(lead.request.id)}</p>
        <p className="mt-1 text-sm text-muted">
          Vista de solo lectura para revisar el caso. No cambia lo que ven las partes
          (los mensajes no se marcan como leídos) y esta consulta queda registrada
          con tu usuario, la fecha y la hora.
        </p>

        <Card className="mt-6 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-semibold">
                {PROPERTY_TYPE_LABELS[lead.request.propertyType]} en {lead.request.ciudad}
                {lead.request.sector ? ` · ${lead.request.sector}` : ""}
              </p>
              <p className="text-sm text-muted">
                Agente: {lead.agent.name} · Usuario: {lead.buyer.name}
              </p>
              <p className="mt-1 text-xs text-muted-2">
                Lead {LEAD_PURCHASE_STATUS_LABELS[lead.status].toLowerCase()} · comprado el{" "}
                {formatDateTime(lead.purchasedAt)}
              </p>
            </div>
            <Badge tone={STATUS_TONE[refund.status]}>
              {REFUND_REQUEST_STATUS_LABELS[refund.status]}
            </Badge>
          </div>
          <p className="mt-3 text-xs text-muted-2">
            Solicitada el {formatDateTime(refund.requestedAt)} por {refund.requestedBy.name} ·
            Motivo: {REFUND_CATEGORY_LABELS[refund.category]}
          </p>
          <p className="mt-2 text-sm text-foreground">{refund.reason}</p>
          {refund.evidence && (
            <p className="mt-1 text-sm text-muted">Evidencia: {refund.evidence}</p>
          )}
          {refund.status !== "PENDING" && (
            <p className="mt-3 text-xs text-muted-2">
              Decidida el {refund.decidedAt ? formatDateTime(refund.decidedAt) : "—"}
              {refund.decidedBy ? ` por ${refund.decidedBy.name}` : ""}
              {refund.decisionReason ? ` · Motivo de la decisión: ${refund.decisionReason}` : ""}
            </p>
          )}
        </Card>

        <BuyerDetails buyer={lead.buyer} />

        <CaseTimeline timeline={data.timeline} />

        <Card className="mt-6 p-5">
          <h2 className="font-semibold">Conversación</h2>
          {!data.hasConversation ? (
            <p className="mt-3 text-sm text-muted-2">Este lead no tiene una conversación.</p>
          ) : (
            <>
              {antes && (
                <p className="mt-2 text-xs text-muted-2">
                  Estás viendo mensajes anteriores.{" "}
                  <Link href={`/admin/devoluciones/${refund.id}`} className="text-accent hover:underline">
                    Ir a los más recientes
                  </Link>
                </p>
              )}
              {data.olderCursor && (
                <p className="mt-3 text-sm">
                  <Link
                    href={`/admin/devoluciones/${refund.id}?antes=${encodeCaseCursor(data.olderCursor)}`}
                    prefetch={false}
                    className="text-accent hover:underline"
                  >
                    Ver mensajes anteriores
                  </Link>
                </p>
              )}
              {data.messages.length === 0 ? (
                <p className="mt-3 text-sm text-muted-2">Todavía no hay mensajes.</p>
              ) : (
                <div className="mt-4 flex flex-col gap-3">
                  {data.messages.map((m) => {
                    const fromAgent = m.sender.role === "AGENT";
                    return (
                      <Fragment key={m.id}>
                        {m.id === data.refundMarker.beforeMessageId && (
                          <RefundMarker
                            requestedAt={refund.requestedAt}
                            messagesAfter={data.refundMarker.messagesAfterRequest}
                          />
                        )}
                        <div className={`flex ${fromAgent ? "justify-start" : "justify-end"}`}>
                          <div
                            className={`max-w-[80%] px-3.5 py-2.5 text-sm ${
                              fromAgent ? "bg-surface-hover text-foreground" : "bg-accent text-accent-foreground"
                            }`}
                          >
                            <p className="text-xs font-medium opacity-80">
                              {m.sender.name} · {ROLE_LABELS[m.sender.role] ?? m.sender.role}
                            </p>
                            <p className="whitespace-pre-wrap break-words">
                              {m.type === "TEXT"
                                ? m.body
                                : m.sharedProperty
                                  ? `Compartió la propiedad «${m.sharedProperty.title}» (${formatUSD(
                                      m.sharedProperty.price,
                                    )}, ${m.sharedProperty.ciudad}).`
                                  : "Compartió una propiedad que ya no está disponible."}
                            </p>
                            {m.type === "PROPERTY_SHARE" && m.body && (
                              <p className="mt-1 whitespace-pre-wrap break-words">{m.body}</p>
                            )}
                            {m.sharedProperty?.source === "snapshot" && (
                              <>
                                <p className="mt-1 text-xs opacity-70">
                                  Datos guardados al compartirse
                                  {m.sharedProperty.capturedAt
                                    ? ` (${formatDateTime(m.sharedProperty.capturedAt)})`
                                    : ""}
                                  .
                                </p>
                                {m.sharedProperty.propertyGone && (
                                  <p className="mt-1 text-xs font-medium text-warning">
                                    La propiedad ya no existe.
                                  </p>
                                )}
                                {!m.sharedProperty.propertyGone && m.sharedProperty.changes.length === 0 && (
                                  <p className="mt-1 text-xs opacity-70">
                                    No ha cambiado desde que se compartió.
                                  </p>
                                )}
                                {m.sharedProperty.changes.length > 0 && (
                                  <div className="mt-1 text-xs font-medium text-warning">
                                    <p>La propiedad cambió después de compartirse:</p>
                                    <ul className="mt-0.5 list-disc pl-4">
                                      {m.sharedProperty.changes.map((c) => (
                                        <li key={c.label}>
                                          {c.label}: {c.before} → {c.after}
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                                {m.sharedProperty.photos && <SharedPhotosForCase photos={m.sharedProperty.photos} />}
                              </>
                            )}
                            {m.sharedProperty?.source === "current" && (
                              <>
                                <p className="mt-1 text-xs opacity-70">
                                  Mensaje anterior a que se guardaran copias de lo compartido: se muestran los datos
                                  de hoy.
                                </p>
                                {m.propertyModifiedAfterShareAt && (
                                  <p className="mt-1 text-xs font-medium text-warning">
                                    Ojo: la propiedad se modificó el{" "}
                                    {formatDateTime(m.propertyModifiedAfterShareAt)}, después de compartirse. Los
                                    datos de arriba pueden no coincidir con lo que se compartió.
                                  </p>
                                )}
                              </>
                            )}
                            <p className="mt-1 text-[11px] opacity-70">{formatDateTime(m.createdAt)}</p>
                          </div>
                        </div>
                      </Fragment>
                    );
                  })}
                  {data.refundMarker.atEnd && (
                    <RefundMarker requestedAt={refund.requestedAt} messagesAfter={0} />
                  )}
                </div>
              )}
            </>
          )}
        </Card>

        {data.sharesWithoutMessage.length > 0 && (
          <Card className="mt-6 p-5">
            <h2 className="font-semibold">Propiedades compartidas sin mensaje en el chat</h2>
            <p className="mt-1 text-sm text-muted">
              Se compartieron antes de que el envío dejara en el chat un mensaje con la copia de lo
              compartido. Se muestran con los datos de hoy, que pueden no coincidir con lo que vio el
              comprador.
            </p>
            <ul className="mt-3 space-y-2 text-sm">
              {data.sharesWithoutMessage.map((s) => (
                <li key={s.id} className="rounded-card border border-border p-3">
                  <p className="font-medium">
                    {s.propertyGone
                      ? "La propiedad ya no existe."
                      : `${s.title} (${formatUSD(s.price ?? "0")}, ${s.ciudad})`}
                  </p>
                  <p className="mt-1 text-xs text-muted-2">Compartida el {formatDateTime(s.sentAt)}</p>
                  {s.modifiedAfterShareAt && (
                    <p className="mt-1 text-xs font-medium text-warning">
                      Ojo: la propiedad se modificó el {formatDateTime(s.modifiedAfterShareAt)}, después de
                      compartirse. Los datos de arriba pueden no coincidir con lo que se compartió.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card className="mt-6 p-5">
          <h2 className="font-semibold">Historial de estados del lead</h2>
          {data.statusHistory.length === 0 ? (
            <p className="mt-3 text-sm text-muted-2">No hay cambios de estado registrados.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {data.statusHistory.map((h) => (
                <li key={h.id} className="border-b border-border pb-2 last:border-b-0">
                  <span className="font-medium">
                    {leadStatusLabel(h.fromStatus)} → {leadStatusLabel(h.toStatus)}
                  </span>
                  <span className="text-muted-2">
                    {" "}
                    · {formatDateTime(h.createdAt)}
                    {h.changedBy
                      ? ` · ${h.changedBy.name} (${ROLE_LABELS[h.changedBy.role] ?? h.changedBy.role})`
                      : ""}
                  </span>
                  {h.reason && <p className="mt-0.5 text-muted">Motivo: {h.reason}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="mt-6 p-5">
          <h2 className="font-semibold">Contactos revelados</h2>
          {data.contactReveals.length === 0 ? (
            <p className="mt-3 text-sm text-muted-2">Todavía no se reveló ningún contacto.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {data.contactReveals.map((r) => (
                <li key={r.id} className="border-b border-border pb-2 last:border-b-0">
                  <span className="font-medium">{CONTACT_METHOD_LABELS[r.method]}</span>
                  <span className="text-muted-2">
                    {" "}
                    · {formatDateTime(r.revealedAt)} · {r.revealedBy.name} (
                    {ROLE_LABELS[r.revealedBy.role] ?? r.revealedBy.role})
                  </span>
                  <p className="mt-0.5 text-muted">
                    {CONTACT_REVEAL_DIRECTION_LABELS[r.direction]} · {CONTACT_REVEAL_PATH_LABELS[r.path]}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </main>
    </>
  );
}

type CaseBuyer = Awaited<ReturnType<typeof getRefundCaseForAdmin>>["lead"]["buyer"];

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-2">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-foreground">{value}</dd>
    </div>
  );
}

// Quién es el comprador y cuánto historial tiene: su cuenta, lo que escribió al
// publicar esta solicitud (puede diferir de la cuenta) y sus cifras en la plataforma.
function BuyerDetails({ buyer }: { buyer: CaseBuyer }) {
  const c = buyer.requestContact;
  const h = buyer.history;
  return (
    <Card className="mt-6 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Datos del comprador</h2>
        {!buyer.active && <Badge tone="warning">Cuenta desactivada</Badge>}
      </div>
      <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <DetailRow label="Nombre completo (cuenta)" value={buyer.name} />
        <DetailRow label="Correo de la cuenta" value={buyer.email} />
        <DetailRow label="Teléfono de la cuenta" value={buyer.phone ?? "No registrado"} />
        <DetailRow label="Usuario desde" value={formatDateTime(buyer.createdAt)} />
      </dl>
      <h3 className="mt-5 text-sm font-semibold">Lo que escribió en esta solicitud</h3>
      <dl className="mt-2 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <DetailRow label="Nombre" value={c.name} />
        <DetailRow label="Teléfono" value={c.phone} />
        <DetailRow label="Correo" value={c.email ?? "No indicado"} />
        <DetailRow label="Prefiere que lo contacten por" value={CONTACT_PREFERENCE_LABELS[c.preference]} />
        <DetailRow label="Solicitud publicada" value={formatDateTime(c.publishedAt)} />
      </dl>
      <h3 className="mt-5 text-sm font-semibold">Historial en la plataforma</h3>
      <dl className="mt-2 grid gap-x-6 gap-y-3 sm:grid-cols-4">
        <DetailRow label="Solicitudes publicadas" value={String(h.requests)} />
        <DetailRow label="Leads comprados por agentes" value={String(h.leadsSold)} />
        <DetailRow label="Devoluciones pedidas" value={String(h.refunds)} />
        <DetailRow label="Devoluciones aprobadas" value={String(h.refundsApproved)} />
      </dl>
    </Card>
  );
}
