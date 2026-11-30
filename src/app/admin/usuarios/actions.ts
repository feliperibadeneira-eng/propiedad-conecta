"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { setUserActive, AdminError } from "@/lib/services/admin";

export async function toggleUserActiveAction(
  userId: string,
  active: boolean,
) {
  const admin = await requireAdmin();
  try {
    await setUserActive(admin.id, userId, active);
  } catch (e) {
    if (!(e instanceof AdminError)) throw e;
    redirect("/admin/usuarios?error=admin");
  }
  revalidatePath("/admin/usuarios");
}
