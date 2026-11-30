// Crea la clave con la que se firman las autorizaciones de despliegue. Se hace
// una sola vez, la hace quien autoriza y la clave privada nunca entra en el
// repositorio. No se conecta a nada.
//
//   npm run deploy:keygen
//   npm run deploy:keygen -- --key=/otra/ruta.pem
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { dirname, relative, resolve } from "path";
import { generateDeployKey, PUBLIC_KEY_VARIABLE } from "../src/lib/deployAuthorization";
import { PrismaGuardError } from "../src/lib/prismaPolicy";
import { ask, assertInteractive } from "../src/lib/terminal";
import { keyPathFrom } from "./deploy-key-path";

async function main() {
  const root = resolve(__dirname, "..");
  const { path, rest } = keyPathFrom(process.argv.slice(2));
  if (rest.length) throw new PrismaGuardError(`Argumentos no válidos: ${rest.join(" ")}`);
  const inside = relative(root, path);
  if (!inside.startsWith("..")) {
    throw new PrismaGuardError("La clave privada no puede guardarse dentro del repositorio.");
  }
  if (existsSync(path)) {
    throw new PrismaGuardError(`Ya existe una clave en ${path}. No se sobrescribe.`);
  }
  assertInteractive();
  const passphrase = await ask("Contraseña nueva para la clave (12 caracteres o más): ", {
    hidden: true,
  });
  if (passphrase.length < 12) throw new PrismaGuardError("La contraseña es demasiado corta.");
  if ((await ask("Repítela: ", { hidden: true })) !== passphrase) {
    throw new PrismaGuardError("Las contraseñas no coinciden.");
  }
  const { privatePem, publicKey } = generateDeployKey(passphrase);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, privatePem, { mode: 0o600, flag: "wx" });
  console.log(`\nClave privada guardada en ${path}`);
  console.log(`Añade en Vercel, solo para producción, la variable ${PUBLIC_KEY_VARIABLE}:`);
  console.log(`\n${publicKey}\n`);
}

main().catch((e) => {
  console.error(e instanceof PrismaGuardError ? e.message : e);
  process.exit(1);
});
