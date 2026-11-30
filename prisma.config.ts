import "dotenv/config";
import { execFileSync } from "child_process";
import { resolve } from "path";
import { defineConfig } from "prisma/config";
import { classifyPrismaCommand } from "./src/lib/prismaPolicy";

// Los comandos de Prisma que cargan este archivo y modifican datos solo trabajan
// contra una instancia local aislada demostrada; la única excepción es
// `migrate deploy` autorizado en el build de producción de Vercel (ver
// src/lib/deployAuthorization.ts). No hay variable de entorno que lo desactive.
//
// Protege de accidentes en los flujos del proyecto; NO es una barrera. Quien
// ejecute Prisma con otra configuración (--config, otra carpeta, o un archivo
// prisma7.config.* o prisma.config.js, que Prisma carga antes que este) no pasa
// por aquí. La barrera real son las credenciales: ver DEPLOY.md.
function datasource() {
  const command = classifyPrismaCommand(
    process.argv.slice(2),
    (path) => resolve(path) === resolve(__dirname, "prisma.config.ts"),
  );
  if (command.access !== "write") {
    return {
      url: process.env["DATABASE_URL"],
      shadowDatabaseUrl: command.access === "none" ? process.env["SHADOW_DATABASE_URL"] : undefined,
    };
  }
  try {
    const output = execFileSync(
      process.execPath,
      ["--import", "tsx", resolve(__dirname, "scripts", "prisma-guard.ts"), JSON.stringify(command)],
      { cwd: __dirname, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return JSON.parse(output) as { url: string; shadowDatabaseUrl?: string };
  } catch (e) {
    const reason = (e as { stderr?: string }).stderr?.trim() || (e as Error).message;
    throw new Error(`Comando de Prisma bloqueado. ${reason}`);
  }
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: datasource(),
});
