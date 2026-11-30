// Paso de migraciones de `npm run build`. Solo hace algo en el build de
// producción de Vercel, y solo aplica migraciones autorizadas. En cualquier otro
// sitio no abre ninguna conexión. Las operaciones locales son `npm run db:*`.
//
// No carga .env a propósito: producción recibe sus variables de la plataforma.
import { execFileSync } from "child_process";
import { createRequire } from "module";
import { resolve } from "path";
import {
  assertProductionMigrationAllowed,
  decideBuildMigrations,
  readBuildHost,
} from "../src/lib/deployAuthorization";
import { PrismaGuardError } from "../src/lib/prismaPolicy";

const root = resolve(__dirname, "..");

async function main() {
  process.chdir(root);
  const host = readBuildHost();
  const { plan, reason } = decideBuildMigrations(process.env, host);
  if (plan === "skip") {
    console.log(`Migraciones omitidas (${reason}). Continúa la compilación.`);
    return;
  }
  const pending = await assertProductionMigrationAllowed(process.env, host);
  if (pending.length === 0) {
    console.log("Producción sin migraciones pendientes.");
    return;
  }
  console.log(`Aplicando migraciones autorizadas: ${pending.join(", ")}`);
  const config = resolve(root, "prisma.config.ts");
  const cli = createRequire(config).resolve("prisma/build/index.js");
  // prisma.config.ts repite la comprobación antes de aplicar nada. Se nombra
  // para que no pueda cargarse otra configuración en su lugar.
  execFileSync(process.execPath, [cli, "migrate", "deploy", "--config", config], {
    cwd: root,
    stdio: "inherit",
  });
}

main().catch((e) => {
  console.error(e instanceof PrismaGuardError ? e.message : e);
  process.exit(1);
});
