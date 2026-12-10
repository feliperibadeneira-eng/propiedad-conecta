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
