import { IMAGE_TYPES, type AllowedFileType } from "@/lib/fileRules";
import { convertGifToPng, isGif, validateAndProcessFile } from "@/lib/fileValidation";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5MB

// Extrae y valida una imagen de un campo de FormData. Devuelve `null` si no
// se adjuntó ningún archivo (el caller decide si eso es un error o no —
// ej. el comprobante de pago es obligatorio, el QR de Deuna al reemplazar
// la configuración no lo es). Tira un Error con mensaje en español si el
// archivo no es una imagen permitida o supera el límite de tamaño. Lo que se
// devuelve es siempre la imagen recodificada (nunca los bytes originales), en
// JPEG, PNG o WebP según su contenido.
//
// Por defecto (comprobantes de pago) la extensión y el tipo declarado deben
// coincidir con el contenido. `compatible` (fotos y QR) acepta, como antes,
// una imagen mal nombrada: decide el contenido. `acceptGif` (QR, que admitía
// cualquier imagen) convierte un GIF a PNG.
export async function parseImageFormFile(
  value: FormDataEntryValue | null,
  opts: {
    allowedTypes?: readonly AllowedFileType[];
    compatible?: boolean;
    acceptGif?: boolean;
  } = {},
): Promise<{ data: Uint8Array<ArrayBuffer>; mimeType: string } | null> {
  if (!(value instanceof File) || value.size === 0) return null;

  if (value.size > MAX_IMAGE_BYTES) {
    throw new Error("La imagen no puede pesar más de 5MB.");
  }
  if (opts.compatible && !value.type.startsWith("image/")) {
    throw new Error("El archivo debe ser una imagen.");
  }

  let bytes: Uint8Array = new Uint8Array(await value.arrayBuffer());
  if (opts.acceptGif && isGif(bytes)) bytes = await convertGifToPng(bytes);

  const processed = await validateAndProcessFile(
    { bytes, fileName: value.name, declaredType: value.type },
    {
      allowed: opts.allowedTypes ?? IMAGE_TYPES,
      maxBytes: MAX_IMAGE_BYTES,
      matchNameAndType: !opts.compatible,
    },
  );
  return { data: new Uint8Array(processed.data), mimeType: processed.mimeType };
}
