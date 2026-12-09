// Firma la autorización de un despliegue con migraciones. No se conecta a
// ninguna base: solo escribe prisma/deploy-authorization.json, que hay que
// revisar y commitear. Exige una terminal interactiva, la clave privada
// (npm run deploy:keygen) y su contraseña. Vale 72 horas.
//
//   npm run deploy:authorize -- <migración> [<migración>...]
import { existsSync, readFileSync, writeFileSync } from "fs";
import { resolve } from "path";
import {
  AUTHORIZATION_FILE,
  canonicalDestination,
  migrationChecksums,
  signAuthorization,
  VALIDITY_HOURS,
} from "../src/lib/deployAuthorization";
import { PrismaGuardError } from "../src/lib/prismaPolicy";
import { ask, assertInteractive } from "../src/lib/terminal";
import { keyPathFrom } from "./deploy-key-path";

async function main() {
  const { path: keyPath, rest: names } = keyPathFrom(process.argv.slice(2));
  process.chdir(resolve(__dirname, ".."));
  const checksums = migrationChecksums();
  const unknown = names.filter((name) => !checksums[name]);
  if (names.length === 0 || unknown.length) {
    throw new PrismaGuardError(
      `Indica las migraciones a autorizar. Existentes:\n  ${Object.keys(checksums).join("\n  ")}`,
    );
  }
  assertInteractive();
  if (!existsSync(keyPath)) {
    throw new PrismaGuardError(`No hay clave en ${keyPath}. Créala con npm run deploy:keygen.`);
  }

  const typed = await ask("Base de producción, como host:puerto/base (sin usuario ni contraseña): ");
  if (typed.includes("@") || typed.includes("://")) {
    throw new PrismaGuardError("Escribe solo host:puerto/base, sin usuario ni contraseña.");
  }
  const destination = canonicalDestination(`postgresql://${typed.trim()}`);
  const projectId = (await ask("ID del proyecto en Vercel (prj_...): ")).trim();
  if (!/^prj_[A-Za-z0-9]+$/.test(projectId)) {
    throw new PrismaGuardError("El ID del proyecto empieza por prj_.");
  }
  console.log(
    `\nDestino: ${destination}\nProyecto: ${projectId}\nVigencia: ${VALIDITY_HOURS} horas\nMigraciones:\n  ${names.join("\n  ")}`,
  );
  if ((await ask("\nEscribe AUTORIZO para confirmar: ")) !== "AUTORIZO") {
    throw new PrismaGuardError("No se autorizó nada.");
  }
  const authorization = signAuthorization({
    destination,
    projectId,
    migrations: Object.fromEntries(names.map((name) => [name, checksums[name]])),
    privatePem: readFileSync(keyPath, "utf8"),
    passphrase: await ask("Contraseña de la clave: ", { hidden: true }),
  });
  writeFileSync(AUTHORIZATION_FILE, `${JSON.stringify(authorization, null, 2)}\n`);
  console.log(`\nEscrito ${AUTHORIZATION_FILE}. Revísalo y commitéalo para desplegar.`);
}

main().catch((e) => {
  console.error(e instanceof PrismaGuardError ? e.message : e);
  process.exit(1);
});
