import { parseWholeNumber } from "@/lib/pricing";
import { PRICING_FIELDS } from "@/lib/pricingFields";
import {
  PACKAGE_ORDER,
  PACKAGE_SETTINGS,
} from "@/lib/services/creditPackages";
import type { CreditPackageType } from "@/generated/prisma/enums";

export type PricingFormResult = {
  // Claves de los campos que no son números enteros dentro de su rango. Si
  // hay alguna, no se guarda NADA del formulario.
  invalid: string[];
  // Lo que cambió respecto a lo vigente: clave → valor nuevo.
  updates: Record<string, string>;
  // Lo mismo con el valor anterior, para dejarlo en el registro de auditoría.
  changes: Record<string, { from: string; to: string }>;
};

// Lee del formulario los costos y precios. Un campo vacío significa «dejar
// como está» (igual que el resto de la Configuración). `current` trae el
// valor vigente de cada campo como texto.
export function parsePricingForm(
  get: (key: string) => unknown,
  current: Record<string, string>,
): PricingFormResult {
  const result: PricingFormResult = { invalid: [], updates: {}, changes: {} };
  for (const field of PRICING_FIELDS) {
    const raw = get(field.def.key);
    if (typeof raw !== "string" || raw.trim() === "") continue;
    const value = parseWholeNumber(raw, field.limits);
    if (value === null) {
      result.invalid.push(field.def.key);
      continue;
    }
    const to = String(value);
    const from = current[field.def.key];
    if (to !== from) {
      result.updates[field.def.key] = to;
      result.changes[field.def.key] = { from, to };
    }
  }
  return result;
}

// Un link de PayPhone cobra el monto con el que se creó. Si cambió el
// PRECIO de un paquete y su link sigue siendo el de antes, los agentes
// pagarían el monto viejo: se avisa al administrador para que cree uno nuevo.
export function packagesWithStaleLink(
  updates: Record<string, string>,
  submittedLink: (key: CreditPackageType) => unknown,
  storedLink: Record<CreditPackageType, string>,
): CreditPackageType[] {
  return PACKAGE_ORDER.filter((key) => {
    if (!(PACKAGE_SETTINGS[key].price.key in updates)) return false;
    const submitted = submittedLink(key);
    const text = typeof submitted === "string" ? submitted.trim() : "";
    return text === "" || text === storedLink[key];
  });
}
