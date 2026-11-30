import { detectFileType, sanitizeFileName } from "@/lib/fileValidation";
import { EXTENSIONS } from "@/lib/fileRules";

// Cabeceras para servir archivos subidos por usuarios. El tipo se decide por
// el contenido, nunca por lo guardado o declarado: si no es una imagen o PDF
// reconocido, se entrega como binario descargable. Solo las imágenes se
// muestran en el navegador.
export function secureFileResponse(
  bytes: Uint8Array,
  fileName: string,
): Response {
  const type = detectFileType(bytes);
  const inline = type !== null && type !== "application/pdf";
  const cleaned = sanitizeFileName(fileName);
  const safeName =
    type && !cleaned.includes(".") ? `${cleaned}.${EXTENSIONS[type][0]}` : cleaned;
  const asciiName = safeName.replace(/[^\x20-\x7e]|["\\]/g, "_");

  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": type ?? "application/octet-stream",
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
    },
  });
}
