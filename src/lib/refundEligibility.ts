// Cuándo puede el agente pedir la devolución de un lead, y POR QUÉ no puede.
//
// Es la regla de siempre, sin cambios: la única novedad es que, en vez de un
// verdadero/falso, devuelve la causa concreta del bloqueo para poder explicarla
// al agente (y decirle desde cuándo podrá pedirla). Sin base de datos ni reloj
// propio: la hora se recibe, para poder probarla.
//
// Regla (purchase.ts, «Garantía del lead»):
//  - Salvo PLATFORM_ERROR, si el agente ya compartió SU contacto con el comprador
//    (externalContactRevealedAt) no puede pedir devolución.
//  - NO_RESPONSE: el lead debe estar «Contactada» y haber pasado el plazo de
//    horas desde su primer mensaje en el chat (contactedAt: el primer mensaje, o
//    compartir una propiedad, pasa el lead a «Contactada» solo).
//  - LEAD_QUALITY y PLATFORM_ERROR: cualquier estado activo, sin plazo.
import type { LeadPurchaseStatus, RefundRequestCategory } from "@/generated/prisma/enums";
import { MODIFIABLE_BY_LEGACY_ACTIONS } from "@/lib/services/constants";
import { LEAD_PURCHASE_STATUS_LABELS, REFUND_CATEGORY_LABELS } from "@/lib/enums";
import { formatDateTime } from "@/lib/format";

export type RefundPurchaseState = {
  status: LeadPurchaseStatus;
  contactedAt: Date | null;
  externalContactRevealedAt: Date | null;
};

export type RefundBlock =
  // El agente ya compartió su propio contacto con el comprador.
  | { code: "OWN_CONTACT_SHARED" }
  // «No respondió» pero el agente todavía no le escribió al comprador.
  | { code: "NOT_CONTACTED_YET" }
  // El comprador marcó que sí lo contactaron (estado «Respondió»).
  | { code: "BUYER_CONFIRMED" }
  // «No respondió» con el lead en otro estado distinto de «Contactada».
  | { code: "STATUS_NOT_CONTACTED"; status: LeadPurchaseStatus }
  // «Contactada» pero sin la fecha del botón (datos antiguos): no hay plazo que contar.
  | { code: "NO_CONTACT_DATE" }
  // Falta tiempo: desde `eligibleAt` podrá pedirla.
  | { code: "WAIT"; eligibleAt: Date; hours: number }
  // El lead ya no está activo.
  | { code: "NOT_ACTIVE"; status: LeadPurchaseStatus };

// Momento desde el que se puede pedir «no respondió», dadas las horas de espera.
export function refundWaitEndsAt(contactedAt: Date, hours: number): Date {
  return new Date(contactedAt.getTime() + hours * 60 * 60 * 1000);
}

// null = se puede pedir. Si no, la causa.
export function refundBlock(
  category: RefundRequestCategory,
  purchase: RefundPurchaseState,
  refundEligibleHours: number,
  now: Date = new Date(),
): RefundBlock | null {
  if (category !== "PLATFORM_ERROR" && purchase.externalContactRevealedAt !== null) {
    return { code: "OWN_CONTACT_SHARED" };
  }
  if (category === "NO_RESPONSE") {
    if (purchase.status === "PURCHASED") return { code: "NOT_CONTACTED_YET" };
    if (purchase.status === "RESPONDED") return { code: "BUYER_CONFIRMED" };
    if (purchase.status !== "CONTACTED") {
      return { code: "STATUS_NOT_CONTACTED", status: purchase.status };
    }
    if (!purchase.contactedAt) return { code: "NO_CONTACT_DATE" };
    const eligibleAt = refundWaitEndsAt(purchase.contactedAt, refundEligibleHours);
    // Mismo cálculo que siempre: horas transcurridas >= plazo.
    const elapsedHours = (now.getTime() - purchase.contactedAt.getTime()) / (1000 * 60 * 60);
    if (!(elapsedHours >= refundEligibleHours)) {
      return { code: "WAIT", eligibleAt, hours: refundEligibleHours };
    }
    return null;
  }
  // LEAD_QUALITY / PLATFORM_ERROR: cualquier estado activo, sin ventana de horas.
  if (!MODIFIABLE_BY_LEGACY_ACTIONS.includes(purchase.status)) {
    return { code: "NOT_ACTIVE", status: purchase.status };
  }
  return null;
}

function statusLabel(status: LeadPurchaseStatus): string {
  return LEAD_PURCHASE_STATUS_LABELS[status];
}

// Texto para el agente (tuteo neutro).
export function refundBlockMessage(block: RefundBlock, category: RefundRequestCategory): string {
  switch (block.code) {
    case "OWN_CONTACT_SHARED":
      return (
        `Ya compartiste tu contacto con el comprador, así que la devolución por «${REFUND_CATEGORY_LABELS[category]}» ` +
        `ya no está disponible. Solo queda «${REFUND_CATEGORY_LABELS.PLATFORM_ERROR}».`
      );
    case "NOT_CONTACTED_YET":
      return (
        "Primero escríbele al comprador por el chat: la devolución porque el usuario no respondió " +
        "se puede pedir cuando pasa el plazo desde tu primer mensaje."
      );
    case "BUYER_CONFIRMED":
      return (
        "El comprador marcó que sí lo contactaste (estado «Respondió»), " +
        "así que la devolución porque no respondió ya no aplica."
      );
    case "STATUS_NOT_CONTACTED":
      return (
        "La devolución porque el usuario no respondió solo se puede pedir con el lead en estado " +
        `«${statusLabel("CONTACTED")}». Ahora está «${statusLabel(block.status)}».`
      );
    case "NO_CONTACT_DATE":
      return "No consta la fecha de tu primer mensaje, así que no se puede calcular el plazo.";
    case "WAIT":
      return (
        `Todavía no pasaron las ${block.hours} horas desde tu primer mensaje al comprador. ` +
        `Podrás pedir la devolución a partir del ${formatDateTime(block.eligibleAt)}.`
      );
    case "NOT_ACTIVE":
      return `Este lead ya no está activo (estado «${statusLabel(block.status)}»), así que no se puede pedir la devolución.`;
  }
}
