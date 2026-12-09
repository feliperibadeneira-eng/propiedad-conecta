import type {
  OperationType,
  PropertyType,
  ContactPreference,
  RequestStatus,
  LeadPurchaseStatus,
  PaymentStatus,
  CreditPurchaseStatus,
  PropertyStatus,
  RefundRequestCategory,
  RefundRequestStatus,
  ContactMethod,
  ContactRevealDirection,
  ContactRevealPath,
} from "@/generated/prisma/enums";

export const OPERATION_TYPE_LABELS: Record<OperationType, string> = {
  COMPRAR: "Comprar",
  ALQUILAR: "Alquilar",
};

export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = {
  DEPARTAMENTO: "Departamento",
  CASA: "Casa",
  TERRENO: "Terreno",
  OFICINA: "Oficina",
  LOCAL_COMERCIAL: "Local comercial",
  BODEGA: "Bodega",
  OTRO: "Otro",
};

export const CONTACT_PREFERENCE_LABELS: Record<ContactPreference, string> = {
  WHATSAPP: "WhatsApp",
  LLAMADA: "Llamada",
  EMAIL: "Email",
};

export const REQUEST_STATUS_LABELS: Record<RequestStatus, string> = {
  BUSCANDO: "Buscando",
  EN_PROCESO: "En proceso",
  PAUSADA: "Pausada",
  CERRADA: "Cerrada",
};

export const PROPERTY_STATUS_LABELS: Record<PropertyStatus, string> = {
  DISPONIBLE: "Disponible",
  PAUSADA: "Pausada",
  CERRADA: "Cerrada",
};

export const LEAD_PURCHASE_STATUS_LABELS: Record<LeadPurchaseStatus, string> = {
  PURCHASED: "Desbloqueada",
  CONTACTED: "Contactada",
  RESPONDED: "Respondió",
  NO_CONTACT: "Sin respuesta",
  NO_MATCH: "No coincide",
  RELEASED: "Liberado",
  REACTIVATED: "Reactivado",
  REFUND_REQUESTED: "Devolución pendiente",
  REFUNDED: "Devuelto",
  APPOINTMENT_SCHEDULED: "Cita agendada",
  CLOSED: "Cerrada",
};

export const REFUND_CATEGORY_LABELS: Record<RefundRequestCategory, string> = {
  NO_RESPONSE: "El usuario no respondió",
  LEAD_QUALITY: "El lead no era válido o de mala calidad",
  PLATFORM_ERROR: "Error de la plataforma",
};

export const REFUND_REQUEST_STATUS_LABELS: Record<RefundRequestStatus, string> = {
  PENDING: "Pendiente",
  APPROVED: "Aprobada",
  REJECTED: "Rechazada",
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  PENDING: "Pendiente",
  SUCCEEDED: "Pagado",
  FAILED: "Fallido",
  REFUNDED: "Reembolsado",
};

export const CREDIT_PURCHASE_STATUS_LABELS: Record<CreditPurchaseStatus, string> = {
  PENDING: "🟡 Pago pendiente",
  APPROVED: "🟢 Aprobado",
  REJECTED: "🔴 Rechazado",
};

// Etiquetas para mostrar las características extra (RequestFeature) de una
// solicitud como algo legible en vez del par clave/valor crudo.
const FEATURE_LABELS: Record<string, string> = {
  furnished: "Amoblado",
  hasElevator: "Ascensor",
  hasTerrace: "Terraza",
  hasPatio: "Patio",
  hasPool: "Piscina",
  hasSecurity: "Seguridad",
};

export function formatFeatureBadge(key: string, value: string): string {
  if (key === "propertyAgeYears") return `Antigüedad máxima: ${value} años`;
  if (key === "otherFeature") return value;
  return FEATURE_LABELS[key] ?? `${key}: ${value}`;
}

export const RELEASE_REASONS = [
  "No tengo propiedades adecuadas",
  "El presupuesto no coincide",
  "La zona no coincide",
  "El cliente no responde",
  "Otro",
] as const;

export const BUYER_OUTCOME_OPTIONS = [
  { value: "CONTACTED", label: "El agente me contactó" },
  { value: "NO_CONTACT", label: "El agente no me ha contactado" },
  { value: "NO_MATCH", label: "El agente no tenía una propiedad adecuada" },
  { value: "BUYER_CLOSED_FOUND", label: "Ya encontré una propiedad" },
  { value: "KEEP_SEARCHING", label: "Quiero seguir buscando" },
] as const;

export const CONTACT_METHOD_LABELS: Record<ContactMethod, string> = {
  PHONE: "Teléfono",
  WHATSAPP: "WhatsApp",
  EMAIL: "Correo",
  OTHER: "Otro",
};

export const CONTACT_REVEAL_DIRECTION_LABELS: Record<ContactRevealDirection, string> = {
  BUYER_TO_AGENT: "Contacto del comprador, visto por el agente",
  AGENT_TO_BUYER: "Contacto del agente, visto por el comprador",
};

export const CONTACT_REVEAL_PATH_LABELS: Record<ContactRevealPath, string> = {
  AGENT_INITIATED: "Lo reveló el agente",
  BUYER_REQUEST_APPROVED: "Autorizado tras una solicitud",
};
