// Filtros de la lista de solicitudes del administrador: los mismos del marketplace
// de los agentes (operación, tipo, ciudad, sector, habitaciones) más el estado, un
// buscador de personas y el orden. Cualquier valor que no sea válido se ignora: la
// URL nunca debe poder romper la página (un «Todos» llega como cadena vacía).
import { OPERATION_TYPE_LABELS, PROPERTY_TYPE_LABELS, REQUEST_STATUS_LABELS } from "@/lib/enums";
import type { OperationType, PropertyType, RequestStatus } from "@/generated/prisma/enums";

export const ADMIN_REQUEST_SORT_LABELS = {
  recientes: "Más recientes",
  antiguas: "Más antiguas",
} as const;

export type AdminRequestSort = keyof typeof ADMIN_REQUEST_SORT_LABELS;

export type AdminRequestFilters = {
  status?: RequestStatus;
  operationType?: OperationType;
  propertyType?: PropertyType;
  ciudad?: string;
  sector?: string;
  bedrooms?: number;
  search?: string;
  sort: AdminRequestSort;
};

const MAX_TEXT = 100;

function first(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  const trimmed = v?.trim().slice(0, MAX_TEXT);
  return trimmed ? trimmed : undefined;
}

function oneOf<T extends string>(value: string | undefined, allowed: Record<T, string>): T | undefined {
  return value !== undefined && Object.hasOwn(allowed, value) ? (value as T) : undefined;
}

export function parseAdminRequestFilters(
  raw: Record<string, string | string[] | undefined>,
): AdminRequestFilters {
  const bedrooms = first(raw.bedrooms);
  return {
    status: oneOf(first(raw.status), REQUEST_STATUS_LABELS),
    operationType: oneOf(first(raw.operationType), OPERATION_TYPE_LABELS),
    propertyType: oneOf(first(raw.propertyType), PROPERTY_TYPE_LABELS),
    ciudad: first(raw.ciudad),
    sector: first(raw.sector),
    bedrooms: bedrooms !== undefined && /^\d{1,2}$/.test(bedrooms) ? Number(bedrooms) : undefined,
    search: first(raw.search),
    sort: oneOf(first(raw.sort), ADMIN_REQUEST_SORT_LABELS) ?? "recientes",
  };
}
