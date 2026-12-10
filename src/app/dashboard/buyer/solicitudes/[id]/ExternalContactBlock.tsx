"use client";

import { useActionState, useRef } from "react";
import { ExternalLink, MessageCircle } from "lucide-react";
import {
  requestExternalContactAction,
  cancelExternalContactAction,
  type ExternalContactState,
} from "./actions";
import { Button, buttonClasses } from "@/components/ui/Button";
import { dialogClasses } from "@/components/ui/Modal";
import { submitKeepingValues } from "@/lib/submitKeepingValues";
import { buyerRequestNoticePoints } from "@/lib/externalContactNotice";
import { buildWhatsAppLink } from "@/lib/whatsapp";
import { BRAND_NAME } from "@/lib/brand";

// Lo que la pantalla del comprador sabe del contacto externo del agente. Lo arma
// el servidor con buyerAgentContactView: aquí solo llegan los medios que el
// agente aprobó, nunca el teléfono, el WhatsApp ni el correo sin aprobar.
export type ExternalContactViewModel =
  | { state: "none"; previouslyRejected: boolean }
  | { state: "pending"; contactReleaseRequestId: string }
  | { state: "waiting"; retryAtLabel: string }
  | { state: "approved"; whatsapp: string | null; phone: string | null; email: string | null }
  | { state: "unavailable" };

const initialState: ExternalContactState = {};

export function ExternalContactBlock({
  requestId,
  leadPurchaseId,
  agentName,
  contact,
}: {
  requestId: string;
  leadPurchaseId: string;
  agentName: string;
  contact: ExternalContactViewModel;
}) {
  switch (contact.state) {
    case "approved":
      return <ApprovedContact agentName={agentName} contact={contact} />;
    case "pending":
      return (
        <PendingRequest
          requestId={requestId}
          contactReleaseRequestId={contact.contactReleaseRequestId}
          agentName={agentName}
        />
      );
    case "waiting":
      return (
        <p className="text-sm text-muted">
          {agentName} prefirió seguir por el chat. Podrás volver a pedir su contacto externo el{" "}
          <strong>{contact.retryAtLabel}</strong>.
        </p>
      );
    case "unavailable":
      return (
        <p className="text-sm text-muted-2">
          El contacto externo no está disponible en el estado actual de este lead.
        </p>
      );
    case "none":
      return (
        <RequestButton
          requestId={requestId}
          leadPurchaseId={leadPurchaseId}
          agentName={agentName}
          previouslyRejected={contact.previouslyRejected}
        />
      );
  }
}

function RequestButton({
  requestId,
  leadPurchaseId,
  agentName,
  previouslyRejected,
}: {
  requestId: string;
  leadPurchaseId: string;
  agentName: string;
  previouslyRejected: boolean;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [state, formAction, pending] = useActionState(
    requestExternalContactAction.bind(null, requestId, leadPurchaseId),
    initialState,
  );

  return (
    <div>
      <p className="text-sm text-muted">
        {previouslyRejected
          ? `${agentName} no aceptó tu solicitud anterior. Puedes volver a pedirla. `
          : "Por ahora hablas con el agente por el chat. "}
        Si quieres hablar por WhatsApp, llamada o correo, pídele que comparta su contacto.
      </p>
      <Button
        type="button"
        variant="accent2"
        size="sm"
        className="mt-3"
        onClick={() => dialogRef.current?.showModal()}
      >
        <ExternalLink size={15} /> Solicitar contacto externo
      </Button>
      <dialog ref={dialogRef} className={dialogClasses()}>
        <form action={formAction} onSubmit={submitKeepingValues(formAction)} className="p-5">
          <h3 className="font-semibold">Pedir contacto externo</h3>
          <p className="mt-1 text-sm text-muted">
            Le vas a pedir a {agentName} que comparta su teléfono, WhatsApp o correo para hablar
            fuera de {BRAND_NAME}.
          </p>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-muted">
            {buyerRequestNoticePoints().map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          {state.error && (
            <p role="alert" className="mt-3 text-sm text-danger">
              {state.error}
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
            <Button type="submit" variant="accent2" className="flex-1" disabled={pending}>
              {pending ? "Enviando..." : "Enviar solicitud"}
            </Button>
          </div>
        </form>
      </dialog>
    </div>
  );
}

function PendingRequest({
  requestId,
  contactReleaseRequestId,
  agentName,
}: {
  requestId: string;
  contactReleaseRequestId: string;
  agentName: string;
}) {
  const [state, formAction, pending] = useActionState(
    cancelExternalContactAction.bind(null, requestId, contactReleaseRequestId),
    initialState,
  );
  return (
    <form action={formAction} onSubmit={submitKeepingValues(formAction)}>
      <p className="text-sm text-muted">
        <strong className="text-foreground">Solicitud enviada.</strong> Esperando la respuesta de{" "}
        {agentName}. Mientras tanto puedes escribirle por el chat.
      </p>
      {state.error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {state.error}
        </p>
      )}
      <Button type="submit" variant="secondary" size="sm" className="mt-3" disabled={pending}>
        {pending ? "Cancelando..." : "Cancelar solicitud"}
      </Button>
    </form>
  );
}

function ApprovedContact({
  agentName,
  contact,
}: {
  agentName: string;
  contact: { whatsapp: string | null; phone: string | null; email: string | null };
}) {
  return (
    <div>
      <p className="text-sm text-muted">{agentName} compartió estos medios de contacto:</p>
      <dl className="mt-2 grid gap-1 text-sm sm:grid-cols-3">
        {contact.whatsapp && <ContactItem label="WhatsApp" value={contact.whatsapp} />}
        {contact.phone && <ContactItem label="Teléfono" value={contact.phone} />}
        {contact.email && <ContactItem label="Correo" value={contact.email} />}
      </dl>
      <div className="mt-3 flex flex-wrap gap-2 text-sm">
        {contact.whatsapp && (
          <a
            href={buildWhatsAppLink(contact.whatsapp, `Hola ${agentName}, te contacto por ${BRAND_NAME}.`)}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClasses("accent2", "sm")}
          >
            <MessageCircle size={15} /> WhatsApp
          </a>
        )}
        {contact.phone && (
          <a href={`tel:${contact.phone}`} className={buttonClasses("secondary", "sm")}>
            Llamar
          </a>
        )}
        {contact.email && (
          <a href={`mailto:${contact.email}`} className={buttonClasses("secondary", "sm")}>
            Email
          </a>
        )}
      </div>
    </div>
  );
}

function ContactItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-2">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
