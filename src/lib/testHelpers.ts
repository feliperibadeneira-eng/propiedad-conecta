// Utilidades compartidas por las pruebas.
import type { prisma } from "./db";
import { LocalOnlyClient } from "./localInstance";

// Primer paso de las pruebas que abren conexiones por su cuenta (clientes
// directos, scripts, túneles): si la base no se demuestra local, fallan aquí y
// no llegan a conectarse a ella.
export async function requireLocalDatabase(): Promise<void> {
  const client = new LocalOnlyClient({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.end();
}

// La base local de `prisma dev` (PGlite) tiene una sola sesión: no ejerce los
// bloqueos de fila y mezcla consultas paralelas. Las pruebas que dependen de
// eso solo corren contra un PostgreSQL real.
export async function singleSessionDatabase(db: typeof prisma): Promise<boolean> {
  const [{ version }] = await db.$queryRaw<{ version: string }[]>`SELECT version()`;
  return version.includes("wasm32");
}

export function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}
