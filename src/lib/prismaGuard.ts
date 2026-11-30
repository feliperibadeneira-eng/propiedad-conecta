// Decide con qué base puede trabajar un comando de Prisma que modifica datos.
import { assertDriverResolvesTarget } from "./dbDriverCheck";
import { isLocalTarget, parseDatabaseTarget } from "./dbTarget";
import {
  assertProductionMigrationAllowed,
  readBuildHost,
  type BuildHost,
} from "./deployAuthorization";
import { LocalOnlyClient } from "./localInstance";
import { PrismaGuardError, type PrismaCommand } from "./prismaPolicy";

type Env = Record<string, string | undefined>;
export type Datasource = { url?: string; shadowDatabaseUrl?: string };

// Demuestra que la URL lleva a una instancia local aislada y devuelve la misma
// URL fijada a la dirección verificada: así Prisma no puede resolver
// "localhost" hacia otro servidor.
export async function proveAndPin(url: string): Promise<{ url: string; identity: string }> {
  const target = parseDatabaseTarget(url);
  if (!isLocalTarget(target)) {
    throw new PrismaGuardError(
      "El destino no es local: este comando solo modifica instancias locales aisladas.",
    );
  }
  assertDriverResolvesTarget(url, target);
  const client = new LocalOnlyClient({ connectionString: url });
  await client.connect();
  await client.end();
  const address = client.verifiedAddress!;
  const pinned = new URL(url);
  pinned.hostname = address.includes(":") ? `[${address}]` : address;
  return {
    url: pinned.toString(),
    identity: `${pinned.hostname}:${target.port}/${target.database}`,
  };
}

export async function resolveWriteDatasource(
  command: PrismaCommand,
  env: Env,
  host: BuildHost = readBuildHost(),
): Promise<Datasource> {
  const url = env.DATABASE_URL;
  if (!url) throw new PrismaGuardError("Falta DATABASE_URL.");

  let local = false;
  try {
    local = isLocalTarget(parseDatabaseTarget(url));
  } catch {
    // Una URL que no se puede validar no se trata como local.
  }
  if (!local) {
    // Producción: solo `migrate deploy`, y solo autorizado.
    if (command.name !== "migrate deploy") {
      throw new PrismaGuardError(
        `El destino no es local: "${command.name}" solo se permite contra una instancia local aislada.`,
      );
    }
    await assertProductionMigrationAllowed(env, host);
    return { url };
  }

  const main = await proveAndPin(url);
  if (!command.usesShadow || !env.SHADOW_DATABASE_URL) return { url: main.url };

  const shadow = await proveAndPin(env.SHADOW_DATABASE_URL);
  // Prisma borra la base shadow: nunca puede ser la principal.
  if (shadow.identity === main.identity) {
    throw new PrismaGuardError("SHADOW_DATABASE_URL apunta a la misma base que DATABASE_URL.");
  }
  return { url: main.url, shadowDatabaseUrl: shadow.url };
}
