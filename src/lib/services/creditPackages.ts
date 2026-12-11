import { prisma, type Db } from "@/lib/db";
import { getSettingValues, SETTINGS, type SettingDef } from "@/lib/settings";
import { PRICING_LIMITS, readWholeNumber } from "@/lib/pricing";
import type { CreditPackageType } from "@/generated/prisma/enums";

// Paquetes (sección 2): sin descuentos inventados, sin expiración, sin
// transferencia entre agentes, sin retiro como dinero — todo eso es texto
// informativo, no reglas que haya que codificar (no hay ningún mecanismo de
// «vencimiento» ni de «transferencia» en el sistema).
//
// Lo FIJO es el nombre y cuál se destaca como «más popular». El precio y
// los créditos de cada paquete los edita el administrador en Configuración
// (ver SETTINGS.package*); los valores de fábrica son los de SETTINGS.
export const PACKAGE_ORDER: readonly CreditPackageType[] = [
  "STARTER",
  "PRO",
  "PREMIUM",
];

export const PACKAGE_NAMES: Record<CreditPackageType, string> = {
  STARTER: "Starter",
  PRO: "Pro",
  PREMIUM: "Premium",
};

const POPULAR_PACKAGE: CreditPackageType = "PRO";

export const PACKAGE_SETTINGS = {
  STARTER: {
    price: SETTINGS.packageStarterPrice,
    credits: SETTINGS.packageStarterCredits,
    payphoneLink: SETTINGS.payphoneLinkStarter,
  },
  PRO: {
    price: SETTINGS.packageProPrice,
    credits: SETTINGS.packageProCredits,
    payphoneLink: SETTINGS.payphoneLinkPro,
  },
  PREMIUM: {
    price: SETTINGS.packagePremiumPrice,
    credits: SETTINGS.packagePremiumCredits,
    payphoneLink: SETTINGS.payphoneLinkPremium,
  },
} as const satisfies Record<
  CreditPackageType,
  { price: SettingDef; credits: SettingDef; payphoneLink: SettingDef }
>;

export type CreditPackage = {
  key: CreditPackageType;
  name: string;
  price: number;
  credits: number;
  popular: boolean;
};

// Los tres paquetes con el precio y los créditos vigentes, en una sola
// consulta. Acepta el `tx` de una transacción abierta.
export async function getCreditPackages(
  db: Db = prisma,
): Promise<Record<CreditPackageType, CreditPackage>> {
  const defs = PACKAGE_ORDER.flatMap((k) => [
    PACKAGE_SETTINGS[k].price,
    PACKAGE_SETTINGS[k].credits,
  ]);
  const values = await getSettingValues(defs, db);
  const build = (key: CreditPackageType): CreditPackage => {
    const { price, credits } = PACKAGE_SETTINGS[key];
    return {
      key,
      name: PACKAGE_NAMES[key],
      price: readWholeNumber(
        values[price.key],
        PRICING_LIMITS.packagePrice,
        Number(price.default),
      ),
      credits: readWholeNumber(
        values[credits.key],
        PRICING_LIMITS.packageCredits,
        Number(credits.default),
      ),
      popular: key === POPULAR_PACKAGE,
    };
  };
  return { STARTER: build("STARTER"), PRO: build("PRO"), PREMIUM: build("PREMIUM") };
}

export async function getCreditPackage(
  key: CreditPackageType,
  db: Db = prisma,
): Promise<CreditPackage> {
  return (await getCreditPackages(db))[key];
}
