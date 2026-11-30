// Reglas puras de archivos, compartidas entre el servidor y los formularios.
// Este archivo no debe importar nada que dependa de Node, para poder usarse
// en el navegador. El navegador solo orienta: la validación real es del
// servidor (fileValidation.ts).

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const EVIDENCE_TYPES = [...IMAGE_TYPES, "application/pdf"] as const;

export type AllowedFileType = (typeof EVIDENCE_TYPES)[number];

export const EXTENSIONS: Record<AllowedFileType, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "application/pdf": ["pdf"],
};

export const EVIDENCE_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const EVIDENCE_MAX_FILES = 5;
export const EVIDENCE_MAX_TOTAL_BYTES = 25 * 1024 * 1024;

export function acceptAttribute(types: readonly AllowedFileType[]): string {
  return [...types, ...types.flatMap((t) => EXTENSIONS[t].map((e) => `.${e}`))].join(",");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
