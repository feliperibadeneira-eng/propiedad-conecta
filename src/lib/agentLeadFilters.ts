// Filtros del marketplace de los agentes. Cualquier valor que no sea válido se ignora:
// la URL nunca debe poder romper la página (un valor inventado en «operationType»
// llegaba tal cual a la base de datos y la página fallaba).
import { OPERATION_TYPE_LABELS, PROPERTY_TYPE_LABELS } from "@/lib/enums";
import { parseRequestCode } from "@/lib/requestCode";
import type { OperationType, PropertyType } from "@/generated/prisma/enums";

export const LEAD_SORT_LABELS = {
  recientes: "Más recientes",
  compatibilidad: "Mayor compatibilidad",
  intencion: "Mayor intención",
} as const;

export type LeadSortKey = keyof typeof LEAD_SORT_LABELS;

export type AgentLeadQuery = {
  filters: {
    operationType?: OperationType;
    propertyType?: PropertyType;
    ciudad?: string;
    sector?: string;
    priceMin?: number;
    priceMax?: number;
    bedrooms?: number;
    // El código ya validado (8 caracteres en minúsculas), listo para buscar.
    code?: string;
  };
  sort: LeadSortKey;
  // Lo que se escribió en «Código de solicitud», tal cual, para volver a mostrarlo.
  codeText?: string;
  // Se escribió algo, pero no tiene forma de código.
  invalidCode: boolean;
};

const MAX_TEXT = 100;
const MAX_MONEY = 1_000_000_000;

function first(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  const trimmed = v?.trim().slice(0, MAX_TEXT);
  return trimmed ? trimmed : undefined;
}

function oneOf<T extends string>(value: string | undefined, allowed: Record<T, string>): T | undefined {
  return value !== undefined && Object.hasOwn(allowed, value) ? (value as T) : undefined;
}

function money(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+(\.\d{1,2})?$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n <= MAX_MONEY ? n : undefined;
}

export function parseAgentLeadQuery(raw: Record<string, string | string[] | undefined>): AgentLeadQuery {
  const bedrooms = first(raw.bedrooms);
  const codeText = first(raw.codigo);
  const code = codeText ? parseRequestCode(codeText) : null;
  return {
    filters: {
      operationType: oneOf(first(raw.operationType), OPERATION_TYPE_LABELS),
      propertyType: oneOf(first(raw.propertyType), PROPERTY_TYPE_LABELS),
      ciudad: first(raw.ciudad),
      sector: first(raw.sector),
      priceMin: money(first(raw.priceMin)),
      priceMax: money(first(raw.priceMax)),
      bedrooms: bedrooms !== undefined && /^\d{1,2}$/.test(bedrooms) ? Number(bedrooms) : undefined,
      code: code ?? undefined,
    },
    sort: oneOf(first(raw.sort), LEAD_SORT_LABELS) ?? "recientes",
    codeText,
    invalidCode: codeText !== undefined && code === null,
  };
}
