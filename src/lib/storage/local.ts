// Adaptador de disco para desarrollo y pruebas. La carpeta está fuera de
// public/ y en .gitignore: solo se lee a través de /api/evidencias.
import { mkdir, readFile, stat, unlink, writeFile } from "fs/promises";
import { dirname, join, resolve } from "path";
import type { EvidenceStorage } from "./index";

const KEY_PATTERN = /^evidence\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export function createLocalStorage(directory?: string): EvidenceStorage {
  // turbopackIgnore: la ruta es dinámica y, sin la marca, el empaquetador
  // incluiría el proyecto entero en las funciones que importan este módulo.
  const root = resolve(
    /* turbopackIgnore: true */ directory ||
      join(/* turbopackIgnore: true */ process.cwd(), ".data"),
  );

  // Las claves las genera el servidor; validarlas impide salir de la carpeta.
  function pathFor(key: string) {
    if (!KEY_PATTERN.test(key)) throw new Error("Clave de almacenamiento no válida.");
    return join(/* turbopackIgnore: true */ root, key);
  }

  return {
    async put(key, data) {
      const path = pathFor(key);
      await mkdir(/* turbopackIgnore: true */ dirname(/* turbopackIgnore: true */ path), { recursive: true, mode: 0o700 });
      // "wx": nunca sobrescribe un archivo existente.
      await writeFile(/* turbopackIgnore: true */ path, data, { flag: "wx", mode: 0o600 });
    },
    async get(key) {
      try {
        return await readFile(/* turbopackIgnore: true */ pathFor(key));
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
    },
    async delete(key) {
      try {
        await unlink(/* turbopackIgnore: true */ pathFor(key));
      } catch (e) {
        if (!isMissing(e)) throw e;
      }
    },
    async exists(key) {
      try {
        await stat(/* turbopackIgnore: true */ pathFor(key));
        return true;
      } catch (e) {
        if (isMissing(e)) return false;
        throw e;
      }
    },
  };
}
