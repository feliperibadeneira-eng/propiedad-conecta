// Asegura las cuentas demo de una base de datos. Ver DEPLOY.md antes de usarlo.
//
// Sin --apply solo lee y muestra el estado. Para escribir exige --apply y
// --confirm-host=<host de DATABASE_URL>, para no actuar sobre otra base por
// descuido.
//
//   npx tsx prisma/secure-demo-accounts.ts
//   npx tsx prisma/secure-demo-accounts.ts create-admin "Nombre" correo@real.com \
//     --apply --confirm-host=<host>
//   npx tsx prisma/secure-demo-accounts.ts secure --verified-admin=correo@real.com \
//     --apply --confirm-host=<host>
import "dotenv/config";
import { createInterface } from "readline";
import { Writable } from "stream";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import {
  createReplacementAdmin,
  DemoSecurityError,
  inspectDemoAccounts,
  secureDemoAccounts,
} from "../src/lib/services/demoSecurity";

function option(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

// La contraseña se teclea sin eco y nunca se pasa como argumento (quedaría en
// el historial de la terminal).
function askHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new DemoSecurityError("Este paso necesita una terminal interactiva.");
  }
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (!muted) process.stdout.write(chunk);
      callback();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new DemoSecurityError("Falta DATABASE_URL.");
  const host = new URL(url).hostname;
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const command = args[0] ?? "inspect";
  const apply = process.argv.includes("--apply");

  if (!["inspect", "create-admin", "secure"].includes(command)) {
    throw new DemoSecurityError(`Comando desconocido: ${command}`);
  }

  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    console.log(`Base de datos: ${host}`);
    const state = await inspectDemoAccounts(db);
    console.log(`Cuentas demo: ${state.demoAccounts.length}`);
    for (const u of state.demoAccounts) {
      console.log(
        `  ${u.email}  ${u.role}  ${u.active ? "ACTIVA" : "desactivada"}  sesiones: ${u._count.sessions}`,
      );
    }
    console.log(
      `Administradores: ${state.totalAdmins} (reales: ${state.realAdmins.length}, reales activos: ${state.activeRealAdmins.length})`,
    );

    if (command === "inspect") return;
    if (!apply) {
      console.log("\nSimulación: no se cambió nada. Repite con --apply para ejecutar.");
      return;
    }
    if (option("confirm-host") !== host) {
      throw new DemoSecurityError(`Confirma el destino con --confirm-host=${host}`);
    }

    if (command === "create-admin") {
      const [, name, email] = args;
      const created = await createReplacementAdmin(db, { name: name ?? "", email: email ?? "" });
      console.log(`\nAdministrador creado: ${created.email}`);
      console.log(`Contraseña (se muestra una sola vez): ${created.password}`);
      console.log("Comprueba que puedes entrar en /login antes de ejecutar 'secure'.");
      return;
    }

    const email = option("verified-admin");
    if (!email) throw new DemoSecurityError("Falta --verified-admin=<correo>.");
    const password = await askHidden(`Contraseña de ${email}: `);
    const { secured } = await secureDemoAccounts(db, {
      verifiedAdminEmail: email,
      verifiedAdminPassword: password,
    });
    console.log(
      secured.length
        ? `\nCuentas aseguradas:\n  ${secured.join("\n  ")}`
        : "\nNo había cuentas pendientes de asegurar.",
    );
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof DemoSecurityError ? e.message : e);
  process.exit(1);
});
