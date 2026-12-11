"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { getPayphoneLinks, SETTINGS, setSetting } from "@/lib/settings";
import { parseImageFormFile } from "@/lib/imageUpload";
import { logAudit } from "@/lib/services/audit";
import { getUnlockCosts } from "@/lib/services/credits";
import {
  getCreditPackages,
  PACKAGE_ORDER,
  PACKAGE_SETTINGS,
} from "@/lib/services/creditPackages";
import { PRICING_FIELD_BY_KEY, PRICING_FIELDS } from "@/lib/pricingFields";
import { packagesWithStaleLink, parsePricingForm } from "@/lib/pricingForm";

// Lo vigente de cada costo y precio, como texto, para comparar con lo que
// llega del formulario.
async function currentPricing(): Promise<Record<string, string>> {
  const [costs, packages] = await Promise.all([getUnlockCosts(), getCreditPackages()]);
  return {
    [SETTINGS.unlockCostComprar.key]: String(costs.COMPRAR),
    [SETTINGS.unlockCostAlquilar.key]: String(costs.ALQUILAR),
    ...Object.fromEntries(
      PACKAGE_ORDER.flatMap((key) => [
        [PACKAGE_SETTINGS[key].price.key, String(packages[key].price)],
        [PACKAGE_SETTINGS[key].credits.key, String(packages[key].credits)],
      ]),
    ),
  };
}

export async function updateSettingsAction(formData: FormData) {
  const admin = await requireAdmin();

  // Primero se validan los costos y precios: si alguno no es un número
  // entero válido no se guarda NADA (ni lo demás del formulario), así nunca
  // queda una configuración a medias.
  const pricing = parsePricingForm((key) => formData.get(key), await currentPricing());
  if (pricing.invalid.length > 0) {
    redirect(`/admin/configuracion?error=${pricing.invalid.join(",")}`);
  }

  // El input de archivo llega como File (no string), así que el loop
  // genérico de abajo ya lo ignora solo — se procesa aparte. Si no se
  // adjuntó un archivo nuevo, se mantiene el QR actual sin tocarlo; si se
  // adjuntó algo inválido (no es imagen, o pesa de más), se ignora en vez
  // de romper el guardado del resto de la configuración.
  try {
    const qrFile = await parseImageFormFile(formData.get(SETTINGS.deunaQrImage.key), {
      compatible: true,
      acceptGif: true,
    });
    if (qrFile) {
      await setSetting(
        SETTINGS.deunaQrImage,
        `data:${qrFile.mimeType};base64,${Buffer.from(qrFile.data).toString("base64")}`,
      );
    }
  } catch (err) {
    console.error("No se pudo actualizar el QR de Deuna", err);
  }

  // Los links guardados ANTES de este guardado, para detectar si el admin
  // cambió un precio sin cambiar el link de PayPhone de ese paquete.
  const storedLinks = await getPayphoneLinks();

  // Los costos y precios ya se validaron arriba: se guardan aparte y el
  // loop genérico los salta (no debe guardarlos sin validar).
  for (const def of Object.values(SETTINGS)) {
    if (PRICING_FIELD_BY_KEY.has(def.key)) continue;
    const value = formData.get(def.key);
    if (typeof value === "string" && value.trim() !== "") {
      await setSetting(def, value.trim());
    }
  }
  for (const field of PRICING_FIELDS) {
    const to = pricing.updates[field.def.key];
    if (to !== undefined) await setSetting(field.def, to);
  }

  await logAudit({
    userId: admin.id,
    action: "SETTINGS_UPDATED",
    entityType: "AdminSetting",
    // Solo los cambios de costos y precios (valor anterior → nuevo): el
    // resto de los ajustes no deja detalle, como siempre.
    metadata:
      Object.keys(pricing.changes).length > 0 ? { pricing: pricing.changes } : undefined,
  });
  revalidatePath("/admin/configuracion");
  revalidatePath("/dashboard/agent/creditos");

  const stale = packagesWithStaleLink(
    pricing.updates,
    (key) => formData.get(PACKAGE_SETTINGS[key].payphoneLink.key),
    storedLinks,
  );
  const params = new URLSearchParams({ guardado: "1" });
  if (stale.length > 0) params.set("revisar-link", stale.join(","));
  redirect(`/admin/configuracion?${params.toString()}`);
}
