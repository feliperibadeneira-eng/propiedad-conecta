"use server";

import { revalidatePath } from "next/cache";
import { requireBuyer } from "@/lib/auth";
import { buyerContactSchema } from "@/lib/validators/profile";
import { updateBuyerContact } from "@/lib/services/buyerProfile";

export type BuyerProfileState = { error?: string; success?: boolean; requestsUpdated?: number };

// Solo lee el teléfono y la preferencia: aunque alguien agregue un campo «name» o
// «email» al formulario, la acción no los mira.
export async function updateBuyerContactAction(
  _prev: BuyerProfileState,
  formData: FormData,
): Promise<BuyerProfileState> {
  const user = await requireBuyer();

  const parsed = buyerContactSchema.safeParse({
    phone: formData.get("phone"),
    contactPreference: formData.get("contactPreference"),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Revisa los datos." };
  }

  const result = await updateBuyerContact({
    userId: user.id,
    buyerProfileId: user.buyerProfileId!,
    ...parsed.data,
  });
  revalidatePath("/dashboard/buyer/perfil");
  revalidatePath("/dashboard/buyer");
  return { success: true, requestsUpdated: result.requestsUpdated };
}
