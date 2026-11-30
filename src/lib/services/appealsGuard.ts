import type { Db } from "@/lib/db";

// Todavía no existe un modelo de apelaciones (fase posterior), así que no hay
// ninguna que pueda estar pendiente. Este es el único punto que debe
// consultar la base cuando se cree: el borrado de evidencias ya lo respeta.
// evidence.test.ts falla si aparece un modelo de apelaciones en el esquema y
// esta función no se actualizó.
export async function countPendingAppeals(db: Db, leadPurchaseId: string): Promise<number> {
  void db;
  void leadPurchaseId;
  return 0;
}
