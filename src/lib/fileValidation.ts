import { createHash } from "crypto";
import sharp from "sharp";
import { EXTENSIONS, type AllowedFileType } from "@/lib/fileRules";

export class FileValidationError extends Error {}

// Un archivo pequeño puede declarar dimensiones enormes y agotar la memoria
// al decodificarse.
const MAX_IMAGE_PIXELS = 40_000_000;

// Contenido activo en PDF. Es una barrera heurística: los objetos
// comprimidos pueden ocultarlo, por eso el PDF además solo se entrega como
// descarga y se marca como no analizado.
//
// Se busca en todo el archivo. Los nombres largos no aparecen por azar en
// contenido binario; /JS y /XFA son tan cortos que sí, así que solo cuentan
// seguidos de un valor válido para esa clave (texto, lista o referencia).
const PDF_ACTIVE_NAMES = /\/(JavaScript|Launch|EmbeddedFiles?|RichMedia)(?![A-Za-z0-9])/;
const PDF_BLANK = "(?:[\\x00\\t\\n\\f\\r ]|%[^\\r\\n]*[\\r\\n])*";
const PDF_REFERENCE =
  "(?=[\\x00\\t\\n\\f\\r %])" + PDF_BLANK + "\\d{1,10}[\\x00\\t\\n\\f\\r ]+\\d{1,5}[\\x00\\t\\n\\f\\r ]+R(?![A-Za-z0-9])";
const PRINTABLE = "[\\t\\n\\f\\r\\x20-\\x7e]";
const PRINTABLE_BUT_CLOSE = "[\\t\\n\\f\\r\\x20-\\x28\\x2a-\\x7e]";
// "(" seguido de una marca de codificación o de texto legible.
const PDF_LITERAL = `\\((?:\\xfe\\xff|\\xff\\xfe|\\xef\\xbb\\xbf|${PRINTABLE}{4}|${PRINTABLE_BUT_CLOSE}{0,3}\\))`;
const PDF_HEX = "<(?:[0-9A-Fa-f][\\x00\\t\\n\\f\\r ]*){2}";
const PDF_SCRIPT = new RegExp(
  `/JS(?:${PDF_BLANK}(?:${PDF_LITERAL}|${PDF_HEX})|${PDF_REFERENCE})`,
);
const PDF_XFA = new RegExp(
  `/XFA(?:${PDF_BLANK}\\[${PDF_BLANK}[(<0-9\\]]|${PDF_REFERENCE})`,
);

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return signature.every((b, i) => bytes[offset + i] === b);
}

// Tipo según los primeros bytes. Nunca según el nombre ni lo que declare el
// cliente.
export function detectFileType(bytes: Uint8Array): AllowedFileType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  return null;
}

// Solo es la etiqueta que ve el usuario: la clave de almacenamiento nunca
// usa el nombre original.
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base
    .normalize("NFC")
    // Controles, marcas de dirección de texto y caracteres reservados.
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>:"|?*]/g, "")
    .trim();
  if (!clean) return "archivo";
  if (clean.length <= 120) return clean;
  const dot = clean.lastIndexOf(".");
  const extension = dot > 0 ? clean.slice(dot).slice(0, 10) : "";
  return clean.slice(0, 120 - extension.length) + extension;
}

function assertSafePdf(bytes: Uint8Array) {
  const text = Buffer.from(bytes)
    .toString("latin1")
    // Los nombres PDF admiten escapes #xx ("/J#61vaScript"). Solo se
    // descodifican dentro de nombres, no en textos ni contenido binario.
    .replace(/\/[^\x00\t\n\f\r ()<>[\]{}/%]*/g, (name) =>
      name.replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
    );
  if (!text.slice(-2048).includes("%%EOF")) {
    throw new FileValidationError("El PDF está incompleto o dañado.");
  }
  if (PDF_ACTIVE_NAMES.test(text) || PDF_SCRIPT.test(text) || PDF_XFA.test(text)) {
    throw new FileValidationError(
      "El PDF contiene elementos activos (scripts, formularios dinámicos o archivos incrustados) y no se acepta.",
    );
  }
}

// Decodifica y vuelve a codificar: descarta metadatos (incluida la
// ubicación) y cualquier contenido que no sean píxeles. Recodificar puede
// agrandar un archivo muy comprimido, así que antes de rechazarlo por tamaño
// se prueba con una compresión mayor.
async function reencodeImage(
  bytes: Uint8Array,
  type: AllowedFileType,
  maxBytes: number,
): Promise<Buffer> {
  const format = type === "image/jpeg" ? "jpeg" : type === "image/png" ? "png" : "webp";
  try {
    const image = sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" });
    const metadata = await image.metadata();
    if (metadata.format !== format) {
      throw new FileValidationError("El contenido de la imagen no coincide con su tipo.");
    }
    const pipeline = image.rotate(); // aplica la orientación antes de perder el EXIF
    const attempts =
      format === "png"
        ? [{ compressionLevel: 9, palette: false }, ...(metadata.isPalette ? [{ palette: true }] : [])]
        : [{ quality: 90 }, { quality: 80 }, { quality: 70 }];
    let output!: Buffer;
    for (const options of attempts) {
      output = await pipeline.clone().toFormat(format, options).toBuffer();
      if (output.byteLength <= maxBytes) break;
    }
    return output;
  } catch (e) {
    if (e instanceof FileValidationError) throw e;
    throw new FileValidationError("La imagen está dañada o es demasiado grande para procesarla.");
  }
}

export type ProcessedFile = {
  data: Buffer;
  mimeType: AllowedFileType;
  originalName: string;
  sha256: string;
};

const megabytes = (bytes: number) => Math.floor(bytes / (1024 * 1024));

// Los GIF no se guardan tal cual: se convierte su primer fotograma a PNG.
export async function convertGifToPng(bytes: Uint8Array): Promise<Buffer> {
  try {
    return await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" })
      .png({ compressionLevel: 9 })
      .toBuffer();
  } catch {
    throw new FileValidationError("La imagen está dañada o es demasiado grande para procesarla.");
  }
}

export function isGif(bytes: Uint8Array): boolean {
  return (
    startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  );
}

export async function validateAndProcessFile(
  input: { bytes: Uint8Array; fileName: string; declaredType: string },
  rules: {
    allowed: readonly AllowedFileType[];
    maxBytes: number;
    // false: manda solo el contenido; se toleran una extensión o un tipo
    // declarado que no coincidan (fotos y QR, que ya se aceptaban así).
    matchNameAndType?: boolean;
  },
): Promise<ProcessedFile> {
  const { bytes, declaredType } = input;
  const tooBig = `El archivo no puede pesar más de ${megabytes(rules.maxBytes)}MB.`;
  if (bytes.byteLength === 0) throw new FileValidationError("El archivo está vacío.");
  if (bytes.byteLength > rules.maxBytes) throw new FileValidationError(tooBig);

  const detected = detectFileType(bytes);
  if (!detected || !rules.allowed.includes(detected)) {
    throw new FileValidationError("Formato no permitido.");
  }
  const originalName = sanitizeFileName(input.fileName);
  const extension = originalName.includes(".")
    ? originalName.split(".").pop()!.toLowerCase()
    : "";
  const strict = rules.matchNameAndType ?? true;
  if (strict && !EXTENSIONS[detected].includes(extension)) {
    throw new FileValidationError("La extensión del archivo no coincide con su contenido.");
  }
  if (strict && declaredType !== detected) {
    throw new FileValidationError("El tipo declarado no coincide con el contenido del archivo.");
  }

  let data: Buffer;
  if (detected === "application/pdf") {
    assertSafePdf(bytes);
    data = Buffer.from(bytes);
  } else {
    data = await reencodeImage(bytes, detected, rules.maxBytes);
    if (data.byteLength > rules.maxBytes) throw new FileValidationError(tooBig);
  }

  return {
    data,
    mimeType: detected,
    originalName,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
}
