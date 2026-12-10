// Acceso del agente al contacto del comprador (teléfono y correo).
//
// Punto único: las consultas de "Mis leads" pasan por withAgentContactGate()
// y las páginas solo pueden leer el contacto desde `contact`. El teléfono y el
// correo se quitan siempre de `request`, así que una página nueva no puede
// mostrarlos por descuido.
//
// Regla: en las compras hechas desde BUYER_CONTACT_REVEAL_FROM el contacto
// permanece oculto hasta que el agente pulsa «Ver contacto» (queda registrado
// como ContactRevealEvent). Las compras anteriores se ven como siempre.
//
// Mientras el contacto está oculto, el nombre del comprador también se protege:
// el agente ve los nombres y la inicial del apellido («Luis M...»). Lo hace el
// servidor aquí y en el chat; las pantallas solo reciben el texto ya protegido.
//
// Esto NO cambia las devoluciones: ver revealBuyerContact() en purchase.ts.
import type { ContactMethod, LeadPurchaseStatus } from "@/generated/prisma/enums";
import { MODIFIABLE_BY_LEGACY_ACTIONS } from "./constants";
import { maskedPersonName } from "@/lib/personName";

// Primer instante en que una compra exige «Ver contacto». Es un valor fijo en
// el código (no una variable de entorno) para que el cambio se active solo al
// desplegar y las compras anteriores conserven sus condiciones.
export const BUYER_CONTACT_REVEAL_FROM = new Date("2026-12-09T04:00:00.000Z");

// Versión del aviso que se muestra antes de revelar; se guarda con cada evento.
export const BUYER_CONTACT_NOTICE_VERSION = "ver-contacto-v1";

export function buyerContactRevealRequired(purchasedAt: Date): boolean {
  return purchasedAt.getTime() >= BUYER_CONTACT_REVEAL_FROM.getTime();
}

// ¿Ya puede el agente ver el contacto (y, con él, el nombre completo) del
// comprador? Sí en las compras anteriores a la regla, o si el comprador reveló su
// contacto a este agente (por «Ver contacto» o por la aprobación del comprador).
export function buyerContactVisibleToAgent(
  purchasedAt: Date,
  contactReveals: { direction: string }[],
): boolean {
  return (
    !buyerContactRevealRequired(purchasedAt) ||
    contactReveals.some((event) => event.direction === "BUYER_TO_AGENT")
  );
}

// Medios que se registran al revelar. El comprador tiene un solo teléfono (sirve
// para llamada y WhatsApp), igual que en approveContactReleaseRequest.
export function buyerContactMethods(request: { contactEmail: string | null }): ContactMethod[] {
  return request.contactEmail ? ["PHONE", "EMAIL"] : ["PHONE"];
}

export type AgentLeadContact =
  | { visible: true; phone: string; email: string | null }
  | { visible: false; canReveal: boolean };

type GateInput = {
  purchasedAt: Date;
  status: LeadPurchaseStatus;
  request: {
    contactName: string;
    contactPhone: string;
    contactEmail: string | null;
    // El nombre y el apellido de la cuenta del comprador, solo para proteger el
    // apellido. Se quita siempre de lo que se devuelve.
    buyer?: { user: { firstNames: string | null; lastNames: string | null } } | null;
  };
  contactReveals: { direction: string; method: ContactMethod }[];
};

export type WithAgentContactGate<T extends GateInput> = Omit<T, "request" | "contactReveals"> & {
  request: Omit<T["request"], "contactPhone" | "contactEmail" | "buyer">;
  contact: AgentLeadContact;
};

export function withAgentContactGate<T extends GateInput>(purchase: T): WithAgentContactGate<T> {
  const { request, contactReveals, ...rest } = purchase;
  const { contactPhone, contactEmail, buyer, ...publicRequest } = request;
  const visible = buyerContactVisibleToAgent(purchase.purchasedAt, contactReveals);
  const contact: AgentLeadContact = visible
    ? { visible: true, phone: contactPhone, email: contactEmail }
    : { visible: false, canReveal: MODIFIABLE_BY_LEGACY_ACTIONS.includes(purchase.status) };
  const shownRequest = visible
    ? publicRequest
    : {
        ...publicRequest,
        contactName: maskedPersonName({
          fullName: request.contactName,
          firstNames: buyer?.user.firstNames,
          lastNames: buyer?.user.lastNames,
        }),
      };
  return { ...rest, request: shownRequest, contact } as unknown as WithAgentContactGate<T>;
}

// ---------------------------------------------------------------------------
// Contacto externo del agente hacia el comprador (Camino B de purchase.ts).
//
// El comprador NO ve el teléfono, el WhatsApp ni el correo del agente por el
// solo hecho de que el agente compró el lead. Debe pedirlo («Solicitar contacto
// externo») y el agente decidir. Esta función es el único lugar que decide qué
// datos del agente llegan a la pantalla del comprador: solo salen los medios que
// el agente aprobó (ContactRevealEvent AGENT_TO_BUYER). Las páginas del comprador
// no pueden leer `agent.user.phone` & co. directamente (lo vigila un test).
// ---------------------------------------------------------------------------

// Tras un rechazo, el comprador puede volver a pedir pasado este plazo.
export const CONTACT_REQUEST_RETRY_HOURS = 24;

// Versiones de los avisos que se aceptan; se guardan con cada solicitud/aprobación.
export const CONTACT_REQUEST_NOTICE_VERSION = "solicitar-contacto-v1";
export const CONTACT_APPROVAL_NOTICE_VERSION = "aprobar-contacto-v1";

// Medios propios del agente que puede compartir.
export const AGENT_SHAREABLE_METHODS = ["PHONE", "WHATSAPP", "EMAIL"] as const satisfies readonly ContactMethod[];
export type AgentShareableMethod = (typeof AGENT_SHAREABLE_METHODS)[number];

export function contactRequestRetryAt(rejectedAt: Date): Date {
  return new Date(rejectedAt.getTime() + CONTACT_REQUEST_RETRY_HOURS * 60 * 60 * 1000);
}

export type BuyerAgentContactView =
  // Puede pedir el contacto. `previouslyRejected`: la última solicitud fue rechazada.
  | { state: "none"; previouslyRejected: boolean }
  // Ya pidió; el agente todavía no responde.
  | { state: "pending"; requestId: string }
  // El agente rechazó hace poco: podrá volver a pedir desde `retryAt`.
  | { state: "waiting"; retryAt: Date }
  // El agente aprobó. Solo vienen los medios que compartió (el resto es null).
  | { state: "approved"; whatsapp: string | null; phone: string | null; email: string | null }
  // El lead ya no está activo: no se puede pedir.
  | { state: "unavailable" };

type AgentContactSource = {
  whatsapp: string | null;
  user: { phone: string | null; email: string };
};

export function buyerAgentContactView(params: {
  status: LeadPurchaseStatus;
  agent: AgentContactSource;
  // Eventos AGENT_TO_BUYER de esta compra.
  reveals: { method: ContactMethod }[];
  // La solicitud más reciente de esta compra (si hay).
  latestRequest: { id: string; status: string; decidedAt: Date | null } | null;
  now?: Date;
}): BuyerAgentContactView {
  const now = params.now ?? new Date();
  const shared = new Set(params.reveals.map((r) => r.method));
  if (shared.size > 0) {
    return {
      state: "approved",
      whatsapp: shared.has("WHATSAPP") ? params.agent.whatsapp : null,
      phone: shared.has("PHONE") ? params.agent.user.phone : null,
      email: shared.has("EMAIL") ? params.agent.user.email : null,
    };
  }
  if (!MODIFIABLE_BY_LEGACY_ACTIONS.includes(params.status)) return { state: "unavailable" };
  const latest = params.latestRequest;
  if (latest?.status === "PENDING") return { state: "pending", requestId: latest.id };
  if (latest?.status === "REJECTED") {
    const retryAt = latest.decidedAt ? contactRequestRetryAt(latest.decidedAt) : null;
    if (retryAt && retryAt.getTime() > now.getTime()) return { state: "waiting", retryAt };
    return { state: "none", previouslyRejected: true };
  }
  return { state: "none", previouslyRejected: false };
}
