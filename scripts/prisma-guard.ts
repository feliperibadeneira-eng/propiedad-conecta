// Lo ejecuta prisma.config.ts antes de un comando que modifica datos. Escribe en
// la salida estándar el destino permitido; si no lo hay, termina con error.
import { resolveWriteDatasource } from "../src/lib/prismaGuard";
import type { PrismaCommand } from "../src/lib/prismaPolicy";

async function main() {
  const command = JSON.parse(process.argv[2]) as PrismaCommand;
  process.stdout.write(JSON.stringify(await resolveWriteDatasource(command, process.env)));
}

main().catch((e) => {
  process.stderr.write(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
