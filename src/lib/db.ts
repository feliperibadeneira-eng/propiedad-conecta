import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import type { Prisma } from "@/generated/prisma/client";
import { databaseConnection } from "@/lib/databaseConnection";

// Una sola instancia de PrismaClient por proceso. En desarrollo, Next.js
// recarga los módulos en cada cambio; la guardamos en globalThis para no
// abrir un pool de conexiones nuevo en cada recarga.
const globalForPrisma = globalThis as unknown as {
  database?: { prisma: PrismaClient; verified: boolean; development: boolean };
};

// Salvo en el despliegue, lanza si la base no es local y verifica cada conexión.
function createDatabase() {
  const { config, ...kind } = databaseConnection();
  return { prisma: new PrismaClient({ adapter: new PrismaPg(config) }), ...kind };
}

const database = globalForPrisma.database ?? createDatabase();
export const prisma = database.prisma;

if (process.env.NODE_ENV !== "production") globalForPrisma.database = database;

// La prueba que exigen las funciones de desarrollo: que la propia conexión de la
// aplicación haya demostrado llegar a una instancia local aislada. En modo
// producción la respuesta siempre es no, también con `next start` contra una
// base local.
export async function isProvenLocalDatabase(): Promise<boolean> {
  if (!database.verified || !database.development) return false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    return false;
  }
}

// Cliente o `tx` de una transacción abierta: firma compartida para que las
// funciones con efectos colaterales (recordStatusChange, logAudit) puedan
// ejecutarse dentro de la misma transacción de negocio que las origina, sin
// duplicar este tipo en cada archivo que lo necesita.
export type Db = typeof prisma | Prisma.TransactionClient;
