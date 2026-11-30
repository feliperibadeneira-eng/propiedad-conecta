// Qué puede hacer cada comando de Prisma, según sus argumentos. Sin
// dependencias: lo cargan la configuración de Prisma y los scripts.
// Falla cerrada: un comando o una opción que no estén aquí se rechazan.

export class PrismaGuardError extends Error {}

export type PrismaAccess =
  // No toca la base de DATABASE_URL.
  | "none"
  // Solo lee: se permite contra cualquier destino.
  | "read"
  // Puede modificar: exige demostrar el destino.
  | "write";

export type PrismaCommand = {
  name: string;
  access: PrismaAccess;
  // Si usa la base "shadow", que Prisma borra y recrea.
  usesShadow: boolean;
};

// Opciones admitidas por comando. Ninguna cambia el destino: --url, --schema,
// --from-url, --to-url y similares no figuran en ninguna lista.
const WRITE_COMMANDS: Record<string, { flags: string[]; usesShadow?: boolean }> = {
  "migrate dev": { flags: ["--name", "-n", "--create-only"], usesShadow: true },
  "migrate deploy": { flags: [] },
  "migrate reset": { flags: ["--force", "-f"] },
  "migrate resolve": { flags: ["--applied", "--rolled-back"] },
  "migrate diff": {
    flags: [
      "--from-empty",
      "--to-empty",
      "--from-schema",
      "--to-schema",
      "--from-migrations",
      "--to-migrations",
      "--from-config-datasource",
      "--to-config-datasource",
      "--script",
      "--exit-code",
      "--output",
      "-o",
    ],
    usesShadow: true,
  },
  "db push": { flags: ["--accept-data-loss", "--force-reset"] },
  "db pull": { flags: ["--print", "--force", "--composite-type-depth"] },
  "db execute": { flags: ["--file", "--stdin"] },
  "db seed": { flags: [] },
  studio: { flags: ["--port", "-p", "--browser", "-b"] },
};
const READ_COMMANDS: Record<string, string[]> = { "migrate status": [] };
const NO_DATABASE = new Set(["generate", "validate", "format", "version", "dev"]);
const COMMON_FLAGS = ["--telemetry-information", "--preview-feature", "--config"];

// `args` son los argumentos tal como se escribieron, sin "node" ni "prisma".
// `isOwnConfig` dice si un valor de --config es la configuración del proyecto.
export function classifyPrismaCommand(
  args: readonly string[],
  isOwnConfig: (path: string) => boolean,
): PrismaCommand {
  const refuse = (reason: string): never => {
    throw new PrismaGuardError(`Comando de Prisma rechazado: ${reason}.`);
  };
  const none = (name: string): PrismaCommand => ({ name, access: "none", usesShadow: false });

  const [first, second] = args;
  if (args.length === 0) return none("help");
  if (args.length === 1 && ["--help", "-h", "--version", "-v"].includes(first)) return none(first);
  if (first.startsWith("-")) refuse("las opciones van después del comando");
  // `generate --sql` consulta la base; se trata como cualquier acceso.
  if (NO_DATABASE.has(first) && !args.includes("--sql")) return none(first);

  const name = first === "studio" ? "studio" : `${first} ${second ?? ""}`.trim();
  const rest = args.slice(name === "studio" ? 1 : 2);
  if (rest.length === 1 && (rest[0] === "--help" || rest[0] === "-h")) return none(name);

  const write = WRITE_COMMANDS[name];
  const flags = write?.flags ?? READ_COMMANDS[name];
  if (!flags) refuse(`"${name}" no está en la lista de comandos admitidos`);

  const allowed = new Set([...flags!, ...COMMON_FLAGS]);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--") refuse('no se admite "--"');
    if (!arg.startsWith("-")) continue; // valor de la opción anterior
    const [flag, ...value] = arg.split("=");
    if (!allowed.has(flag)) refuse(`la opción ${flag} no se admite en "${name}"`);
    if (flag === "--config") {
      const path = value.length ? value.join("=") : rest[i + 1];
      if (!path || !isOwnConfig(path)) refuse("--config solo puede apuntar a prisma.config.ts");
    }
  }
  return {
    name,
    access: write ? "write" : "read",
    usesShadow: Boolean(write?.usesShadow),
  };
}
