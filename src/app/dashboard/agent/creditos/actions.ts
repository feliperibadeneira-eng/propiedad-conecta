"use server";

import { revalidatePath } from "next/cache";
import { requireAgent } from "@/lib/auth";
import { createCreditPurchaseRequest } from "@/lib/services/creditPurchases";
import { PurchaseError } from "@/lib/services/purchase";
import { parseWholeNumber, PRICING_LIMITS } from "@/lib/pricing";
import { parseImageFormFile } from "@/lib/imageUpload";
import type { CreditPackageType } from "@/generated/prisma/enums";

export type SubmitPurchaseState = { error?: string; success?: boolean };

// Sección 5: esto SOLO crea el registro PENDING. No toca creditsBalance —
// eso únicamente ocurre cuando un admin aprueba (ver creditPurchases.ts).
// El comprobante es obligatorio: sin una imagen válida, no se crea la
// solicitud (el <input required> ya lo exige en el cliente, esto es el
// check server-side real).
export async function submitCreditPurchaseAction(
  packageKey: CreditPackageType,
  _prev: SubmitPurchaseState,
  formData: FormData,
): Promise<SubmitPurchaseState> {
  const user = await requireAgent();

  let receipt;
  try {
    receipt = await parseImageFormFile(formData.get("receipt"));
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Comprobante inválido." };
  }
  if (!receipt) {
    return { error: "Debes adjuntar una imagen del comprobante de pago." };
  }

  // El precio y los créditos que mostraba el diálogo. Si faltan (una
  // pantalla abierta antes de esta versión), se usa lo vigente sin comparar.
  const price = parseWholeNumber(formData.get("expectedPrice"), PRICING_LIMITS.packagePrice);
  const credits = parseWholeNumber(formData.get("expectedCredits"), PRICING_LIMITS.packageCredits);
  const expected = price !== null && credits !== null ? { price, credits } : undefined;

  try {
    await createCreditPurchaseRequest(user.agentProfileId!, packageKey, receipt, expected);
  } catch (e) {
    if (e instanceof PurchaseError) return { error: e.message };
    throw e;
  }
  revalidatePath("/dashboard/agent/creditos");
  return { success: true };
}
