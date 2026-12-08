// Comprobantes de pago. Su tipo se decide por el contenido, nunca por lo que
// declare el cliente ni por lo guardado en la base: así un archivo que el
// navegador podría interpretar como página no se muestra, tampoco si se subió
// antes de existir esta comprobación.
import { parseImageFormFile } from "./imageUpload";

export const RECEIPT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

type ReceiptType = (typeof RECEIPT_TYPES)[number];

const EXTENSIONS: Record<ReceiptType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return signature.every((byte, i) => bytes[offset + i] === byte);
}

export function detectReceiptType(bytes: Uint8Array): ReceiptType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  // "RIFF" ···· "WEBP"
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  return null;
}

// Igual que parseImageFormFile, pero solo admite JPEG, PNG y WebP, y devuelve
// el tipo que corresponde al contenido.
export async function parseReceiptFormFile(value: FormDataEntryValue | null) {
  const file = await parseImageFormFile(value);
  if (!file) return null;

  const mimeType = detectReceiptType(file.data);
  if (!mimeType) {
    throw new Error("El comprobante debe ser una imagen JPG, PNG o WebP.");
  }
  return { data: file.data, mimeType };
}

// Respuesta para entregar un comprobante guardado. Lo que no sea una imagen
// reconocida se descarga como binario; en ningún caso puede ejecutar nada.
export function receiptResponse(bytes: Uint8Array, baseName: string): Response {
  const type = detectReceiptType(bytes);
  const disposition = type ? "inline" : "attachment";
  const fileName = `${baseName}.${type ? EXTENSIONS[type] : "bin"}`;

  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": type ?? "application/octet-stream",
      "Content-Disposition": `${disposition}; filename="${fileName}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
    },
  });
}
