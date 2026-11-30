// Almacenamiento privado de evidencias, desacoplado del proveedor.
//
// El proveedor de producción está PENDIENTE de decisión (ver
// docs/almacenamiento-evidencias.md). Mientras no se elija, en producción y en
// Vercel no hay almacenamiento y la carga queda deshabilitada: a propósito no
// existe ninguna alternativa temporal pública o insegura.
import { createLocalStorage } from "./local";

export interface EvidenceStorage {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  // null si el archivo no existe. Cualquier otro fallo lanza.
  get(key: string): Promise<Buffer | null>;
  // Borrar algo que no existe no es un error.
  delete(key: string): Promise<void>;
  // Solo responde false cuando consta que no existe; ante la duda, lanza.
  exists(key: string): Promise<boolean>;
}

export class StorageNotConfiguredError extends Error {
  constructor() {
    super("El almacenamiento de archivos todavía no está configurado en este entorno.");
  }
}

type Env = Record<string, string | undefined>;

// El adaptador local escribe en disco: solo sirve para desarrollo y pruebas.
export function isEvidenceStorageAvailable(env: Env = process.env): boolean {
  return env.NODE_ENV !== "production" && !env.VERCEL && !env.VERCEL_ENV;
}

export function getEvidenceStorage(env: Env = process.env): EvidenceStorage {
  if (!isEvidenceStorageAvailable(env)) throw new StorageNotConfiguredError();
  return createLocalStorage(env.EVIDENCE_LOCAL_DIR);
}
