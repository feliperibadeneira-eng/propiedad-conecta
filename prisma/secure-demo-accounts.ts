// Asegura las cuentas demo y recupera el acceso administrativo. Ver DEPLOY.md
// antes de usarlo. La URL de la base se toma de DATABASE_URL: no la escribas en
// la línea de comandos (quedaría en el historial de la terminal).
//
// Sin --apply solo lee y muestra el estado, en una transacción de solo
// lectura. Para escribir exige --apply,
// --confirm-target=<usuario@host:puerto/base> y una instancia local aislada
// demostrada: una base remota, o un túnel en localhost, se rechazan.
//
//   npx tsx prisma/secure-demo-accounts.ts
//   npx tsx prisma/secure-demo-accounts.ts create-admin "Nombre" correo@real.com \
//     --apply --confirm-target=<destino>
//     (solo si nadie puede entrar: --lost-access=uno@real.com,otro@real.com)
//   npx tsx prisma/secure-demo-accounts.ts secure --verified-admin=correo@real.com \
//     --apply --confirm-target=<destino>
import "dotenv/config";
import { createInterface } from "readline";
import { Writable } from "stream";
import { DatabaseTargetError, describeTarget } from "../src/lib/dbTarget";
import { LocalInstanceError } from "../src/lib/localInstance";
import {
  checkTarget,
  openLocalWriteDatabase,
  parseScriptArgs,
  readOnly,
  ScriptError,
} from "../src/lib/scriptDatabase";
import {
  createReplacementAdmin,
  DemoSecurityError,
  inspectDemoAccounts,
  secureDemoAccounts,
} from "../src/lib/services/demoSecurity";

const VALUE_OPTIONS = ["confirm-target", "verified-admin", "lost-access"];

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
  const { positional, options, apply } = parseScriptArgs(process.argv.slice(2), VALUE_OPTIONS);
  const command = positional[0] ?? "inspect";
  const expected = { inspect: 1, "create-admin": 3, secure: 1 }[command];
  if (!expected) throw new DemoSecurityError(`Comando desconocido: ${command}`);
  if (positional.length > expected) throw new DemoSecurityError("Sobran argumentos.");

  // El destino se valida entero antes de abrir ninguna conexión.
  const url = process.env.DATABASE_URL;
  const target = checkTarget(url);
  const destination = describeTarget(target);
  console.log(`Destino: ${destination}  (sslmode: ${target.sslmode ?? "sin definir"})`);

  const writes = command !== "inspect" && apply;
  if (writes && options.get("confirm-target") !== destination) {
    throw new DemoSecurityError(`Confirma el destino con --confirm-target=${destination}`);
  }

  // Para escribir hay que demostrar que es una base local aislada; para mirar
  // basta una transacción de solo lectura.
  const db = writes ? await openLocalWriteDatabase(url) : null;
  try {
    const state = db ? await inspectDemoAccounts(db) : await readOnly(url, inspectDemoAccounts);
    console.log(`Cuentas demo: ${state.demoAccounts.length}`);
    for (const u of state.demoAccounts) {
      console.log(
        `  ${u.email}  ${u.role}  ${u.active ? "ACTIVA" : "desactivada"}  sesiones: ${u._count.sessions}`,
      );
    }
    console.log(
      `Administradores: ${state.totalAdmins} (reales: ${state.realAdmins.length}, reales activos: ${state.activeRealAdmins.length})`,
    );
    for (const a of state.realAdmins) {
      console.log(`  ${a.email}  ${a.active ? "ACTIVO" : "desactivado"}`);
    }

    if (command === "inspect") return;
    if (!db) {
      console.log("\nSimulación: no se cambió nada. Repite con --apply para ejecutar.");
      return;
    }

    if (command === "create-admin") {
      const [, name, email] = positional;
      const created = await createReplacementAdmin(db, {
        name: name ?? "",
        email: email ?? "",
        lostAccessEmails: options.get("lost-access")?.split(","),
      });
      console.log(`\nAdministrador creado: ${created.email}`);
      console.log(`Contraseña (se muestra una sola vez): ${created.password}`);
      console.log("Comprueba que puedes entrar en /login antes de ejecutar 'secure'.");
      return;
    }

    const email = options.get("verified-admin");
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
    await db?.$disconnect();
  }
}

main().catch((e) => {
  const expected = [DemoSecurityError, DatabaseTargetError, LocalInstanceError, ScriptError];
  console.error(expected.some((type) => e instanceof type) ? e.message : e);
  process.exit(1);
});
