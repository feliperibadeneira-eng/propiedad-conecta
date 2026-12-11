import { prisma } from "@/lib/db";
import { getUnlockCosts } from "@/lib/services/credits";
import { OCCUPYING_STATUSES } from "@/lib/services/constants";
import type { OperationType, PropertyType, RequestStatus } from "@/generated/prisma/enums";

// Matching inicial Property (oferta) <-> PropertyRequest (demanda).
//
// El score de 0-100 es un RANKING de compatibilidad para ordenar/priorizar
// resultados — NO es una probabilidad ni una certeza estadística, no
// prometas "92% de probabilidad de cerrar" en ningún texto de UI que lo
// consuma.
//
// Separado a propósito de src/lib/services/matching.ts (que compara el
// PERFIL GENERAL del agente — workAreas/propertyTypes — contra una
// PropertyRequest, usado hoy en el marketplace de leads). Este archivo
// compara una Property específica contra una PropertyRequest específica.
// No se tocan ni calculateMatchScore ni matchLabel de matching.ts.

// ---------- Configuración de pesos (fácil de recalibrar con datos reales) ----------

// Deben sumar 100 — lo confirma un test dedicado.
export const PROPERTY_MATCH_WEIGHTS = {
  price: 35,
  sector: 20,
  bedrooms: 20,
  squareMeters: 15,
  bathrooms: 10,
} as const;

// Por debajo de este score un resultado no se considera relevante y se
// descarta antes de llegar a la UI.
export const PROPERTY_MATCH_THRESHOLD = 35;

// Multiplicadores (0-1) que cada factor cuantitativo aplica sobre su peso,
// según qué tan bien calza. Centralizados junto a los pesos para que
// calibrar ambos a la vez sea un solo lugar.
export const PRICE_OVERAGE_FACTORS = {
  withinBudget: 1,
  mildOverage: 0.6,
  moderateOverage: 0.3,
  farOverage: 0,
} as const;

// % sobre priceMax que define cada escalón de PRICE_OVERAGE_FACTORS.
export const PRICE_OVERAGE_THRESHOLDS = {
  mild: 0.1,
  moderate: 0.25,
} as const;

export const SECTOR_FACTORS = {
  match: 1,
  unknown: 0.6,
  mismatch: 0.25,
} as const;

export const ROOM_COUNT_FACTORS = {
  meetsOrExceeds: 1,
  offByOne: 0.5,
  insufficient: 0,
} as const;

export const SQUARE_METERS_FACTORS = {
  meetsOrExceeds: 1,
  closeDeficit: 0.5,
  insufficient: 0,
} as const;

// % por debajo del mínimo pedido que todavía cuenta como "cerca".
export const SQUARE_METERS_DEFICIT_THRESHOLD = 0.1;

export const PROPERTY_MATCH_BANDS = [
  { min: 90, label: "Excelente" },
  { min: 75, label: "Muy bueno" },
  { min: 55, label: "Bueno" },
  { min: PROPERTY_MATCH_THRESHOLD, label: "Débil" },
  { min: 0, label: "Bajo" },
] as const;

// Mismo concepto de "solicitud activa" que ya usa
// getAvailableRequestsForAgent() en leads.ts — no se inventa uno nuevo.
const ACTIVE_REQUEST_STATUSES: RequestStatus[] = ["BUSCANDO", "EN_PROCESO"];

const norm = (s: string) => s.trim().toLowerCase();

// ---------- Tipos de entrada (estructurales — aceptan tanto filas de Prisma
// como fixtures planos en los tests) ----------

export type PropertyForMatching = {
  operationType: OperationType;
  propertyType: PropertyType;
  ciudad: string;
  sector: string | null;
  price: number | string | { toString(): string };
  squareMeters: number;
  bedrooms: number | null;
  bathrooms: number | null;
};

export type RequestForMatching = {
  operationType: OperationType;
  propertyType: PropertyType;
  ciudad: string;
  sector: string | null;
  priceMin: number | string | { toString(): string };
  priceMax: number | string | { toString(): string };
  minSquareMeters: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
};

// ---------- Gates duros ----------
//
// El status (Property.DISPONIBLE / PropertyRequest BUSCANDO-EN_PROCESO) no
// se evalúa acá: esta función es pura y no recibe status — ese gate vive en
// la query de listCompatibleRequestsForProperty().
export function passesHardGates(
  property: PropertyForMatching,
  request: RequestForMatching,
): boolean {
  if (property.operationType !== request.operationType) return false;
  if (property.propertyType !== request.propertyType) return false;
  if (norm(property.ciudad) !== norm(request.ciudad)) return false;
  return true;
}

// ---------- Factores cuantitativos ----------

function scorePrice(propertyPrice: number, priceMax: number): number {
  if (propertyPrice <= priceMax) {
    return PROPERTY_MATCH_WEIGHTS.price * PRICE_OVERAGE_FACTORS.withinBudget;
  }
  const overagePct = (propertyPrice - priceMax) / priceMax;
  if (overagePct <= PRICE_OVERAGE_THRESHOLDS.mild) {
    return PROPERTY_MATCH_WEIGHTS.price * PRICE_OVERAGE_FACTORS.mildOverage;
  }
  if (overagePct <= PRICE_OVERAGE_THRESHOLDS.moderate) {
    return PROPERTY_MATCH_WEIGHTS.price * PRICE_OVERAGE_FACTORS.moderateOverage;
  }
  return PROPERTY_MATCH_WEIGHTS.price * PRICE_OVERAGE_FACTORS.farOverage;
}

function scoreSector(propertySector: string | null, requestSector: string | null): number {
  if (!propertySector || !requestSector) {
    return PROPERTY_MATCH_WEIGHTS.sector * SECTOR_FACTORS.unknown;
  }
  return norm(propertySector) === norm(requestSector)
    ? PROPERTY_MATCH_WEIGHTS.sector * SECTOR_FACTORS.match
    : PROPERTY_MATCH_WEIGHTS.sector * SECTOR_FACTORS.mismatch;
}

// Habitaciones y baños comparten la misma lógica (un mínimo pedido, un
// valor ofrecido) — solo cambia el peso.
function scoreRoomCount(
  propertyValue: number | null,
  requestedMinimum: number | null,
  weight: number,
): number {
  if (requestedMinimum == null) return weight * ROOM_COUNT_FACTORS.meetsOrExceeds;
  const value = propertyValue ?? 0;
  if (value >= requestedMinimum) return weight * ROOM_COUNT_FACTORS.meetsOrExceeds;
  if (value === requestedMinimum - 1) return weight * ROOM_COUNT_FACTORS.offByOne;
  return weight * ROOM_COUNT_FACTORS.insufficient;
}

function scoreSquareMeters(propertySquareMeters: number, requestedMinimum: number | null): number {
  if (requestedMinimum == null) {
    return PROPERTY_MATCH_WEIGHTS.squareMeters * SQUARE_METERS_FACTORS.meetsOrExceeds;
  }
  if (propertySquareMeters >= requestedMinimum) {
    return PROPERTY_MATCH_WEIGHTS.squareMeters * SQUARE_METERS_FACTORS.meetsOrExceeds;
  }
  const deficitPct = (requestedMinimum - propertySquareMeters) / requestedMinimum;
  if (deficitPct <= SQUARE_METERS_DEFICIT_THRESHOLD) {
    return PROPERTY_MATCH_WEIGHTS.squareMeters * SQUARE_METERS_FACTORS.closeDeficit;
  }
  return PROPERTY_MATCH_WEIGHTS.squareMeters * SQUARE_METERS_FACTORS.insufficient;
}

// ---------- API pública ----------

// Función pura — sin DB, fácil de testear con fixtures en memoria. 0 si no
// pasa los gates duros; de lo contrario, 0-100.
export function calculatePropertyMatchScore(
  property: PropertyForMatching,
  request: RequestForMatching,
): number {
  if (!passesHardGates(property, request)) return 0;

  const propertyPrice = Number(property.price);
  const priceMax = Number(request.priceMax);

  const total =
    scorePrice(propertyPrice, priceMax) +
    scoreSector(property.sector, request.sector) +
    scoreRoomCount(property.bedrooms, request.bedrooms, PROPERTY_MATCH_WEIGHTS.bedrooms) +
    scoreSquareMeters(property.squareMeters, request.minSquareMeters) +
    scoreRoomCount(property.bathrooms, request.bathrooms, PROPERTY_MATCH_WEIGHTS.bathrooms);

  return Math.round(Math.min(100, total));
}

export function propertyMatchLabel(score: number): string {
  for (const band of PROPERTY_MATCH_BANDS) {
    if (score >= band.min) return band.label;
  }
  return "Bajo";
}

// ---------- Por qué coincide (para mostrarle al agente, en lenguaje simple) ----------
//
// Cada razón sale de los mismos factores que suman el puntaje, así que lo que se lee
// («Dentro del presupuesto») siempre cuadra con los puntos.
export type MatchReasonTone = "good" | "partial" | "bad";
export type MatchReason = { key: string; tone: MatchReasonTone; text: string };

function toneOf(score: number, weight: number): MatchReasonTone {
  if (score >= weight) return "good";
  if (score <= 0) return "bad";
  return "partial";
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function roomReason(
  key: string,
  propertyValue: number | null,
  requestedMinimum: number | null,
  weight: number,
  words: { one: string; many: string; the: string; has: string },
): MatchReason | null {
  if (requestedMinimum == null) return null;
  const tone = toneOf(scoreRoomCount(propertyValue, requestedMinimum, weight), weight);
  const value = propertyValue ?? 0;
  if (tone === "good") {
    return { key, tone, text: `${words.has} que pide (${requestedMinimum} o más)` };
  }
  const missing = requestedMinimum - value;
  return {
    key,
    tone,
    text:
      propertyValue == null
        ? `Tu propiedad no indica ${words.the}; pide ${requestedMinimum}`
        : `A tu propiedad ${missing === 1 ? "le falta" : "le faltan"} ${plural(missing, words.one, words.many)} (pide ${requestedMinimum})`,
  };
}

// Lista ordenada de razones; vacía si la propiedad no pasa los filtros duros
// (operación, tipo y ciudad), porque entonces no hay nada que comparar.
export function explainPropertyMatch(
  property: PropertyForMatching,
  request: RequestForMatching,
): MatchReason[] {
  if (!passesHardGates(property, request)) return [];
  const reasons: MatchReason[] = [];

  const price = Number(property.price);
  const priceMax = Number(request.priceMax);
  const priceTone = toneOf(scorePrice(price, priceMax), PROPERTY_MATCH_WEIGHTS.price);
  reasons.push({
    key: "price",
    tone: priceTone,
    text:
      priceTone === "good"
        ? "Dentro de su presupuesto"
        : `${Math.round(((price - priceMax) / priceMax) * 100)}% sobre su presupuesto máximo`,
  });

  const sectorTone = toneOf(scoreSector(property.sector, request.sector), PROPERTY_MATCH_WEIGHTS.sector);
  reasons.push({
    key: "sector",
    tone: sectorTone,
    text:
      sectorTone === "good"
        ? "Mismo sector"
        : !property.sector || !request.sector
          ? "Sector sin confirmar"
          : `Otro sector (pide ${request.sector})`,
  });

  const bedrooms = roomReason("bedrooms", property.bedrooms, request.bedrooms, PROPERTY_MATCH_WEIGHTS.bedrooms, {
    one: "habitación",
    many: "habitaciones",
    the: "las habitaciones",
    has: "Tiene las habitaciones",
  });
  if (bedrooms) reasons.push(bedrooms);

  if (request.minSquareMeters != null) {
    const tone = toneOf(
      scoreSquareMeters(property.squareMeters, request.minSquareMeters),
      PROPERTY_MATCH_WEIGHTS.squareMeters,
    );
    reasons.push({
      key: "squareMeters",
      tone,
      text:
        tone === "good"
          ? `Cumple los m² que pide (${request.minSquareMeters} m² o más)`
          : `Faltan ${request.minSquareMeters - property.squareMeters} m² para el mínimo que pide (${request.minSquareMeters} m²)`,
    });
  }

  const bathrooms = roomReason("bathrooms", property.bathrooms, request.bathrooms, PROPERTY_MATCH_WEIGHTS.bathrooms, {
    one: "baño",
    many: "baños",
    the: "los baños",
    has: "Tiene los baños",
  });
  if (bathrooms) reasons.push(bathrooms);

  return reasons;
}

// Solicitudes activas potencialmente compatibles con UNA propiedad del
// agente autenticado. Ownership verificado acá mismo (no confía en que el
// caller ya lo haya hecho) — mismo patrón que cada función de
// properties.ts/propertyImages.ts. El `select` de PropertyRequest excluye
// a propósito contactName/contactPhone/contactEmail: la protección de
// privacidad vive en la consulta, no en que la UI decida no renderizarlos.
export async function listCompatibleRequestsForProperty(
  agentProfileId: string,
  propertyId: string,
) {
  const property = await prisma.property.findFirst({
    where: { id: propertyId, agentId: agentProfileId },
  });
  if (!property) throw new Error("Propiedad no encontrada");

  // Gate duro de status: una propiedad pausada/cerrada no busca matches.
  if (property.status !== "DISPONIBLE") return [];

  const requests = await prisma.propertyRequest.findMany({
    where: {
      status: { in: ACTIVE_REQUEST_STATUSES },
      operationType: property.operationType,
      propertyType: property.propertyType,
      ciudad: { equals: property.ciudad, mode: "insensitive" },
      // Las que este agente ya desbloqueó no se le vuelven a ofrecer (igual que en el
      // marketplace): están en «Mis leads».
      purchases: { none: { agentId: agentProfileId } },
    },
    select: {
      id: true,
      operationType: true,
      propertyType: true,
      provincia: true,
      ciudad: true,
      sector: true,
      priceMin: true,
      priceMax: true,
      bedrooms: true,
      bathrooms: true,
      minSquareMeters: true,
      status: true,
      createdAt: true,
      maxAgents: true,
      // Solo para contar los cupos ocupados: no se devuelve.
      purchases: { select: { status: true } },
      // contactName / contactPhone / contactEmail deliberadamente omitidos.
    },
  });

  const unlockCosts = await getUnlockCosts();
  return requests
    .map(({ purchases, ...request }) => ({
      ...request,
      matchScore: calculatePropertyMatchScore(property, request),
      reasons: explainPropertyMatch(property, request),
      unlockCost: unlockCosts[request.operationType],
      availableSlots:
        request.maxAgents - purchases.filter((p) => OCCUPYING_STATUSES.includes(p.status)).length,
    }))
    // Sin cupo libre no se puede desbloquear: no tiene sentido ofrecerla.
    .filter((r) => r.availableSlots > 0 && r.matchScore >= PROPERTY_MATCH_THRESHOLD)
    .sort((a, b) => b.matchScore - a.matchScore);
}
