import type { LeadPurchaseStatus } from "@/generated/prisma/enums";
import { MODIFIABLE_BY_LEGACY_ACTIONS } from "@/lib/services/constants";

// Cuándo el chat de un lead acepta mensajes nuevos.
//
// El chat solo está abierto mientras el lead está activo y sin devolución
// pendiente: son los mismos estados desde los que el agente puede operar el lead
// (MODIFIABLE_BY_LEGACY_ACTIONS). Con una devolución solicitada, la conversación
// pasa a ser parte del caso que revisa el administrador y no debe cambiar; una
// vez devuelto, liberado o reasignado el lead, tampoco tiene sentido seguir
// escribiendo. La conversación sigue siendo legible para las dos partes.
//
// Si el administrador rechaza la devolución, el lead vuelve al estado que tenía
// antes (leadPurchaseStatusBefore) y el chat se abre solo, sin ningún paso extra.
//
// Este módulo es puro (sin base de datos): lo usan el servidor, que es quien
// rechaza el envío, y los paneles del navegador, que solo muestran el aviso.

export type ChatClosedReason = "REFUND_PENDING" | "LEAD_ENDED";

export function chatClosedReason(status: LeadPurchaseStatus): ChatClosedReason | null {
  if (MODIFIABLE_BY_LEGACY_ACTIONS.includes(status)) return null;
  return status === "REFUND_REQUESTED" ? "REFUND_PENDING" : "LEAD_ENDED";
}

// Mismo texto en pantalla y en el error del servidor, para las dos partes.
export const CHAT_CLOSED_TEXT: Record<ChatClosedReason, string> = {
  REFUND_PENDING:
    "El chat está cerrado mientras se revisa una solicitud de devolución. Puedes leer la conversación, pero no enviar mensajes nuevos. Si la solicitud se rechaza, el chat se vuelve a abrir.",
  LEAD_ENDED:
    "Este chat está cerrado porque el lead ya no está activo. Puedes leer la conversación, pero no enviar mensajes nuevos.",
};
