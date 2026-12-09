// Comprueba que el controlador `pg` resuelve exactamente el mismo destino que
// se mostró y confirmó. No abre ninguna conexión.
import { Client } from "pg";
import { DatabaseTargetError, type DatabaseTarget } from "./dbTarget";

type Resolved = {
  host: string;
  port: number;
  database: string;
  user: string;
  options?: string;
};

export function assertDriverResolvesTarget(url: string, target: DatabaseTarget): void {
  const { connectionParameters: actual } = new Client({
    connectionString: url,
  }) as unknown as { connectionParameters: Resolved };

  const bare = (host: string) => host.replace(/^\[|\]$/g, "");
  if (
    bare(actual.host) !== bare(target.host) ||
    actual.port !== target.port ||
    actual.database !== target.database ||
    actual.user !== target.user
  ) {
    throw new DatabaseTargetError(
      "El controlador se conectaría a un destino distinto del que muestra la URL.",
    );
  }
  // PGOPTIONS puede cambiar, por ejemplo, el esquema sobre el que se escribe.
  if (actual.options) {
    throw new DatabaseTargetError("Quita la variable PGOPTIONS antes de continuar.");
  }
}
