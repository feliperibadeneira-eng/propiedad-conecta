// Operaciones LOCALES sobre la base: `npm run db:*`. Todas, también las que solo
// consultan, exigen demostrar que DATABASE_URL es una instancia local aislada:
// nada de producción pasa por estos comandos. Los argumentos que cambien el
// destino se rechazan.
import "dotenv/config";
import { spawnSync } from "child_process";
import { createRequire } from "module";
import { resolve } from "path";
import { DatabaseTargetError } from "../src/lib/dbTarget";
import { LocalInstanceError } from "../src/lib/localInstance";
import { proveAndPin } from "../src/lib/prismaGuard";
import { classifyPrismaCommand, PrismaGuardError } from "../src/lib/prismaPolicy";

const root = resolve(__dirname, "..");
const config = resolve(root, "prisma.config.ts");

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a === "--config" || a.startsWith("--config="))) {
    throw new PrismaGuardError("No se admite --config.");
  }
  classifyPrismaCommand(args, () => false);
  const url = process.env.DATABASE_URL;
  if (!url) throw new PrismaGuardError("Falta DATABASE_URL.");
  await proveAndPin(url);

  // prisma.config.ts vuelve a comprobarlo antes de modificar nada.
  const cli = createRequire(config).resolve("prisma/build/index.js");
  const result = spawnSync(process.execPath, [cli, ...args, "--config", config], {
    cwd: root,
    stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
}

main().catch((e) => {
  const expected = [PrismaGuardError, LocalInstanceError, DatabaseTargetError];
  console.error(expected.some((type) => e instanceof type) ? e.message : e);
  process.exit(1);
});
