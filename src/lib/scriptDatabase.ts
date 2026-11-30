// Cómo abren la base de datos los scripts de prisma/ y cómo leen sus
// argumentos. Reglas comunes:
//   - El destino se valida entero antes de conectarse.
//   - Solo se escribe en una instancia local aislada demostrada (ver
//     localInstance.ts). Un host remoto, o un túnel en localhost, se rechazan.
//   - Para solo mirar, todo ocurre dentro de una transacción de solo lectura.
import { Client, type PoolConfig } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "../generated/prisma/client";
import { assertDriverResolvesTarget } from "./dbDriverCheck";
import {
  assertEncryptedIfRemote,
  DatabaseTargetError,
  parseDatabaseTarget,
  type DatabaseTarget,
} from "./dbTarget";
import { assertLocalIsolatedInstance, localOnlyPoolConfig } from "./localInstance";

export class ScriptError extends Error {}

// Un argumento desconocido o mal escrito detiene el script en lugar de
// ignorarse.
export function parseScriptArgs(argv: string[], valueOptions: readonly string[]) {
  const positional: string[] = [];
  const options = new Map<string, string>();
  let apply = false;
  for (const arg of argv) {
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    if (arg === "--apply") {
      apply = true;
      continue;
    }
    const [name, ...value] = arg.slice(2).split("=");
    if (!valueOptions.includes(name) || value.length === 0 || options.has(name)) {
      throw new ScriptError(`Opción no válida: --${name}`);
    }
    options.set(name, value.join("="));
  }
  return { positional, options, apply };
}

export function checkTarget(url: string | undefined): DatabaseTarget {
  const target = parseDatabaseTarget(url);
  assertEncryptedIfRemote(target);
  assertDriverResolvesTarget(url!, target);
  return target;
}

const client = (config: PoolConfig) => new PrismaClient({ adapter: new PrismaPg(config) });

// Solo lectura limitada a una transacción. No se cambia el modo de la sesión:
// en `prisma dev` hay una sola, y quedaría bloqueada para todos.
export async function readOnly<T>(
  url: string | undefined,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const target = checkTarget(url);
  const db = client({ connectionString: url });
  try {
    return await db.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        const [server] = await tx.$queryRaw<{ database: string }[]>`
          SELECT current_database() AS database`;
        if (server.database !== target.database) {
          throw new DatabaseTargetError(
            "El servidor respondió desde una base distinta a la indicada.",
          );
        }
        return fn(tx);
      },
      { timeout: 30_000 },
    );
  } finally {
    await db.$disconnect();
  }
}

export async function openLocalWriteDatabase(url: string | undefined): Promise<PrismaClient> {
  const target = checkTarget(url);
  const config = localOnlyPoolConfig(url);
  // Se comprueba ya, para fallar antes de empezar y con un mensaje claro; el
  // pool repite la comprobación en cada conexión.
  const probe = new Client({ connectionString: url });
  await probe.connect();
  try {
    await assertLocalIsolatedInstance(probe, target.database);
  } finally {
    await probe.end();
  }
  return client(config);
}
