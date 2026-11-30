// Utilidades para pruebas de concurrencia.
import type { prisma } from "./db";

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
