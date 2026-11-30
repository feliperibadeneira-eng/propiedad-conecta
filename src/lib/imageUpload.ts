import { IMAGE_TYPES, type AllowedFileType } from "@/lib/fileRules";
import { validateAndProcessFile } from "@/lib/fileValidation";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB

// Extrae y valida una imagen de un campo de FormData. Devuelve `null` si no
// se adjuntó ningún archivo (el caller decide si eso es un error o no —
// ej. el comprobante de pago es obligatorio, el QR de Deuna al reemplazar
// la configuración no lo es). Tira un Error con mensaje en español si el
// archivo no es una imagen permitida o supera el límite de tamaño. Solo se
// admiten JPEG, PNG y WebP, comprobados por su contenido, y lo que se
// devuelve es la imagen recodificada (nunca los bytes originales).
export async function parseImageFormFile(
  value: FormDataEntryValue | null,
  opts: { allowedTypes?: readonly AllowedFileType[] } = {},
): Promise<{ data: Uint8Array<ArrayBuffer>; mimeType: string } | null> {
  if (!(value instanceof File) || value.size === 0) return null;

  if (value.size > MAX_IMAGE_BYTES) {
    throw new Error("La imagen no puede pesar más de 5MB.");
  }

  const processed = await validateAndProcessFile(
    {
      bytes: new Uint8Array(await value.arrayBuffer()),
      fileName: value.name,
      declaredType: value.type,
    },
    { allowed: opts.allowedTypes ?? IMAGE_TYPES, maxBytes: MAX_IMAGE_BYTES },
  );
  return { data: new Uint8Array(processed.data), mimeType: processed.mimeType };
}
