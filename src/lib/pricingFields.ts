import { SETTINGS, type SettingDef } from "@/lib/settings";
import { PRICING_LIMITS, type WholeNumberLimits } from "@/lib/pricing";
import {
  PACKAGE_NAMES,
  PACKAGE_ORDER,
  PACKAGE_SETTINGS,
} from "@/lib/services/creditPackages";

// Los campos de costos y precios de Configuración: qué ajuste guarda cada
// uno, cómo se llama en pantalla y entre qué números enteros se acepta.
// Los usan la pantalla (para dibujarlos y explicar un error) y la acción de
// guardar (para validarlos todos antes de tocar nada).
export type PricingField = {
  def: SettingDef;
  label: string;
  limits: WholeNumberLimits;
};

export const PRICING_FIELDS: readonly PricingField[] = [
  {
    def: SETTINGS.unlockCostComprar,
    label: "Costo de desbloquear una solicitud de compra",
    limits: PRICING_LIMITS.unlockCost,
  },
  {
    def: SETTINGS.unlockCostAlquilar,
    label: "Costo de desbloquear una solicitud de alquiler",
    limits: PRICING_LIMITS.unlockCost,
  },
  ...PACKAGE_ORDER.flatMap((key): PricingField[] => [
    {
      def: PACKAGE_SETTINGS[key].price,
      label: `Precio del paquete ${PACKAGE_NAMES[key]}`,
      limits: PRICING_LIMITS.packagePrice,
    },
    {
      def: PACKAGE_SETTINGS[key].credits,
      label: `Créditos del paquete ${PACKAGE_NAMES[key]}`,
      limits: PRICING_LIMITS.packageCredits,
    },
  ]),
];

export const PRICING_FIELD_BY_KEY: ReadonlyMap<string, PricingField> = new Map(
  PRICING_FIELDS.map((f) => [f.def.key, f]),
);
