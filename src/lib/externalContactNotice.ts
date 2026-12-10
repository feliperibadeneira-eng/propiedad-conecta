// Textos de los avisos del contacto externo (comprador ↔ agente). Viven en un solo
// lugar para que el diálogo del comprador, el del agente y las pruebas digan lo mismo.
//
// Si se cambia el texto de forma que cambie lo que la persona acepta, hay que
// subir la versión (CONTACT_REQUEST_NOTICE_VERSION / CONTACT_APPROVAL_NOTICE_VERSION
// en contactAccess.ts): cada solicitud guarda la versión que se aceptó.
import { CONTACT_REQUEST_RETRY_HOURS } from "@/lib/services/contactAccess";
import { REFUND_CATEGORY_LABELS } from "@/lib/enums";

// Lo que lee el comprador antes de pedir el contacto del agente.
export function buyerRequestNoticePoints(): string[] {
  return [
    "Al pedirlo, autorizas que el agente vea tu teléfono y, si lo indicaste, tu correo.",
    "Solo verás los medios que el agente decida compartir. Puede aceptar o no.",
    "Una vez compartido, el contacto no se puede retirar.",
    `Si el agente no acepta, podrás volver a pedirlo pasadas ${CONTACT_REQUEST_RETRY_HOURS} horas.`,
  ];
}

// Lo que lee el agente antes de aprobar.
export function agentApprovalNoticePoints(): string[] {
  return [
    "El comprador verá solo los medios que marques. Tú verás su teléfono y, si lo indicó, su correo.",
    `Después de compartir tu contacto ya no podrás pedir la devolución del crédito por «${REFUND_CATEGORY_LABELS.NO_RESPONSE}» ni por «${REFUND_CATEGORY_LABELS.LEAD_QUALITY}». Solo quedará «${REFUND_CATEGORY_LABELS.PLATFORM_ERROR}».`,
    "Queda registrado con fecha y hora, y no se puede deshacer.",
  ];
}

export const AGENT_METHOD_LABELS = {
  PHONE: "Teléfono",
  WHATSAPP: "WhatsApp",
  EMAIL: "Correo",
} as const;
