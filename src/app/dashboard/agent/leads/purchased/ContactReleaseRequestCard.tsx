"use client";

import { useActionState, useRef } from "react";
import { ExternalLink } from "lucide-react";
import {
  approveContactReleaseAction,
  rejectContactReleaseAction,
  type ContactReleaseDecisionState,
} from "./actions";
import { Button } from "@/components/ui/Button";
import { dialogClasses } from "@/components/ui/Modal";
import { submitKeepingValues } from "@/lib/submitKeepingValues";
import { agentApprovalNoticePoints, AGENT_METHOD_LABELS } from "@/lib/externalContactNotice";
import { AGENT_SHAREABLE_METHODS } from "@/lib/services/contactAccess";

const initialState: ContactReleaseDecisionState = {};

// Aviso en «Mis leads» y en la ficha del lead: el comprador pidió hablar fuera de
// la plataforma. El agente decide: aprobar (elige qué medios suyos comparte) o
// rechazar. Aprobar es irreversible y bloquea las devoluciones ordinarias, por eso
// el diálogo lo dice antes de confirmar.
export function ContactReleaseRequestCard({
  contactReleaseRequestId,
  buyerName,
  requestedAtLabel,
  own,
}: {
  contactReleaseRequestId: string;
  buyerName: string;
  requestedAtLabel: string;
  // Los medios propios del agente (es su dato: lo ve para saber qué comparte).
  own: { phone: string | null; whatsapp: string | null; email: string | null };
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [approveState, approveAction, approving] = useActionState(
    approveContactReleaseAction.bind(null, contactReleaseRequestId),
    initialState,
  );
  const [rejectState, rejectAction, rejecting] = useActionState(
    rejectContactReleaseAction.bind(null, contactReleaseRequestId),
    initialState,
  );
  const values: Record<(typeof AGENT_SHAREABLE_METHODS)[number], string | null> = {
    PHONE: own.phone,
    WHATSAPP: own.whatsapp,
    EMAIL: own.email,
  };
  const error = approveState.error ?? rejectState.error;

  return (
    <div className="mt-4 rounded-card border border-accent/40 bg-accent/5 p-4">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <ExternalLink size={15} className="text-accent" />
        {buyerName} pidió contacto externo
      </p>
      <p className="mt-1 text-sm text-muted">
        Quiere hablar contigo fuera de la plataforma. Pidió el {requestedAtLabel}. Puedes aprobarlo o
        seguir por el chat.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          variant="accent2"
          size="sm"
          onClick={() => dialogRef.current?.showModal()}
        >
          Aprobar…
        </Button>
        <form action={rejectAction} onSubmit={submitKeepingValues(rejectAction)}>
          <Button type="submit" variant="secondary" size="sm" disabled={rejecting}>
            {rejecting ? "Rechazando..." : "Rechazar"}
          </Button>
        </form>
      </div>

      <dialog ref={dialogRef} className={dialogClasses()}>
        <form action={approveAction} onSubmit={submitKeepingValues(approveAction)} className="p-5">
          <h3 className="font-semibold">Compartir tu contacto con {buyerName}</h3>
          <fieldset className="mt-3">
            <legend className="text-sm text-muted">Marca los medios que quieres compartir:</legend>
            <div className="mt-2 space-y-2">
              {AGENT_SHAREABLE_METHODS.map((method) => {
                const value = values[method];
                return (
                  <label
                    key={method}
                    className={`flex items-start gap-2 text-sm ${value ? "" : "text-muted-2"}`}
                  >
                    <input
                      type="checkbox"
                      name="methods"
                      value={method}
                      defaultChecked={!!value}
                      disabled={!value}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium">{AGENT_METHOD_LABELS[method]}</span>
                      {value ? `: ${value}` : " — no tienes uno registrado (agrégalo en Mi perfil)"}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <ul className="mt-4 list-disc space-y-1.5 pl-5 text-sm text-muted">
            {agentApprovalNoticePoints().map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          {approveState.error && (
            <p role="alert" className="mt-3 text-sm text-danger">
              {approveState.error}
            </p>
          )}
          <div className="mt-4 flex gap-2">
            <Button
              type="button"
              variant="secondary"
              className="flex-1"
              onClick={() => dialogRef.current?.close()}
            >
              Cancelar
            </Button>
            <Button type="submit" variant="accent2" className="flex-1" disabled={approving}>
              {approving ? "Compartiendo..." : "Compartir mi contacto"}
            </Button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
