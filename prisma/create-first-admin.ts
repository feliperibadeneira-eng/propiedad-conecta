// Crea la primera cuenta de administrador en una base de datos vacía sin
// cargar datos de ejemplo (el seed.ts borra usuarios existentes). Hoy solo
// puede escribir en una instancia local: para producción falta un
// procedimiento autorizado (ver DEPLOY.md).
//
// Uso (DATABASE_URL se toma del entorno o de .env; no la escribas en la línea
// de comandos, quedaría en el historial de la terminal):
//   npx tsx prisma/create-first-admin.ts "Tu nombre" "tu@email.com"
//   npx tsx prisma/create-first-admin.ts "Tu nombre" "tu@email.com" \
//     --apply --confirm-target=<usuario@host:puerto/base>
//
// Sin --apply solo comprueba, en modo de solo lectura. Solo escribe en una
// instancia local aislada demostrada, con las mismas comprobaciones de destino
// que secure-demo-accounts.ts: una base remota, o un túnel en localhost, se
// rechazan.
//
// Es seguro correrlo: si ya existe un administrador, no hace nada y te
// avisa (para no crear cuentas admin duplicadas por error o por accidente).
import "dotenv/config";
import { randomBytes } from "crypto";
import type { Prisma, PrismaClient } from "../src/generated/prisma/client";
import { hashPassword } from "../src/lib/password";
import { DatabaseTargetError, describeTarget } from "../src/lib/dbTarget";
import { LocalInstanceError } from "../src/lib/localInstance";
import {
  checkTarget,
  openLocalWriteDatabase,
  parseScriptArgs,
  readOnly,
  ScriptError,
} from "../src/lib/scriptDatabase";

let prisma: PrismaClient | undefined;

const SAFE_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
function generatePassword(): string {
  const bytes = randomBytes(10);
  let out = "";
  for (let i = 0; i < 10; i++) out += SAFE_CHARS[bytes[i] % SAFE_CHARS.length];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

async function assertCanCreate(
  db: PrismaClient | Prisma.TransactionClient,
  adminEmail: string,
) {
  // Regla principal: esto no es una pantalla de "promover a admin" — es un
  // arranque de una sola vez. Si ya existe cualquier administrador, nos
  // negamos a crear otro acá (evita que este script se use para ir
  // sumando admins sin control). Para admins adicionales, hacerlo a mano.
  const existingAdmin = await db.user.findFirst({
    where: { role: "ADMIN" },
  });
  if (existingAdmin) {
    throw new ScriptError(
      `Ya existe un administrador ("${existingAdmin.email}") — no se creó nada nuevo. Este script es solo para el primer admin; para sumar otro, hacelo manualmente por ahora.`,
    );
  }

  const existingEmail = await db.user.findUnique({
    where: { email: adminEmail },
  });
  if (existingEmail) {
    throw new ScriptError(
      `Ya existe una cuenta con el email "${adminEmail}" (rol ${existingEmail.role}) — usa otro email.`,
    );
  }
}

async function main() {
  const { positional, options, apply } = parseScriptArgs(process.argv.slice(2), [
    "confirm-target",
  ]);
  const [adminName, rawEmail] = positional;
  if (!adminName || !rawEmail || positional.length > 2) {
    throw new ScriptError(
      'Uso: npx tsx prisma/create-first-admin.ts "Tu nombre" "tu@email.com" [--apply --confirm-target=<destino>]',
    );
  }
  const adminEmail = rawEmail.trim().toLowerCase();
  if (!adminEmail.includes("@") || !adminEmail.includes(".")) {
    throw new ScriptError(`"${rawEmail}" no parece un email válido.`);
  }

  const url = process.env.DATABASE_URL;
  const destination = describeTarget(checkTarget(url));
  console.log(`Destino: ${destination}`);
  if (apply && options.get("confirm-target") !== destination) {
    throw new ScriptError(`Confirma el destino con --confirm-target=${destination}`);
  }

  if (!apply) {
    // Las mismas comprobaciones, en una transacción de solo lectura.
    await readOnly(url, (tx) => assertCanCreate(tx, adminEmail));
    console.log(
      `Simulación: no se creó nada. Repite con --apply --confirm-target=${destination}`,
    );
    return;
  }
  prisma = await openLocalWriteDatabase(url);
  await assertCanCreate(prisma, adminEmail);

  const password = generatePassword();
  await prisma.user.create({
    data: {
      name: adminName,
      email: adminEmail,
      passwordHash: await hashPassword(password),
      role: "ADMIN",
    },
  });

  console.log("Administrador creado:");
  console.log("");
  console.log(`  Email:      ${adminEmail}`);
  console.log(`  Contraseña: ${password}`);
  console.log("");
  console.log(
    "Guarda esta contraseña ahora — no se vuelve a mostrar. Entra en /login con estas credenciales.",
  );
}

main()
  .catch((e) => {
    const expected =
      e instanceof ScriptError ||
      e instanceof LocalInstanceError ||
      e instanceof DatabaseTargetError;
    console.error(expected ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma?.$disconnect());
