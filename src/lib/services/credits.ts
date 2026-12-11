import { prisma, type Db } from "@/lib/db";
import { getSettingValues, SETTINGS, type SettingDef } from "@/lib/settings";
import { PRICING_LIMITS, readWholeNumber } from "@/lib/pricing";
import type { OperationType } from "@/generated/prisma/enums";

// Sección 6: el costo de desbloquear un lead depende del tipo de
// operación. Lo edita el administrador en Configuración (ver
// SETTINGS.unlockCost*); los valores de fábrica son 10 (comprar) y 2
// (alquilar). El nuevo costo solo vale para desbloqueos futuros: cada
// LeadPurchase guarda lo que costó y la devolución devuelve esa cantidad.
export const UNLOCK_COST_SETTINGS = {
  COMPRAR: SETTINGS.unlockCostComprar,
  ALQUILAR: SETTINGS.unlockCostAlquilar,
} as const satisfies Record<OperationType, SettingDef>;

// Los dos costos en una sola consulta. Para listas (muchas solicitudes) se
// pide una vez y se reparte, en vez de consultar por cada fila. Acepta el
// `tx` de una transacción abierta para que el cobro lea el costo vigente
// dentro de la misma transacción.
export async function getUnlockCosts(
  db: Db = prisma,
): Promise<Record<OperationType, number>> {
  const defs = Object.values(UNLOCK_COST_SETTINGS);
  const values = await getSettingValues(defs, db);
  const cost = (op: OperationType) => {
    const def = UNLOCK_COST_SETTINGS[op];
    return readWholeNumber(
      values[def.key],
      PRICING_LIMITS.unlockCost,
      Number(def.default),
    );
  };
  return { COMPRAR: cost("COMPRAR"), ALQUILAR: cost("ALQUILAR") };
}

export async function getUnlockCost(
  operationType: OperationType,
  db: Db = prisma,
): Promise<number> {
  return (await getUnlockCosts(db))[operationType];
}

export async function listCreditLedger(agentProfileId: string, limit = 20) {
  return prisma.creditLedgerEntry.findMany({
    where: { agentId: agentProfileId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}
