// Archivos reales mínimos para pruebas.
import sharp from "sharp";

type Format = "jpeg" | "png" | "webp" | "gif";

export async function sampleImage(format: Format, size = 8): Promise<Uint8Array<ArrayBuffer>> {
  const image = sharp({
    create: { width: size, height: size, channels: 3, background: { r: 20, g: 90, b: 60 } },
  });
  const buffer = await image.toFormat(format).toBuffer();
  return new Uint8Array(buffer);
}

export function samplePdf(body = "", size = 0): Uint8Array<ArrayBuffer> {
  const head = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog ${body} >>\nendobj\n`;
  const tail = "\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";
  const padding = " ".repeat(Math.max(0, size - head.length - tail.length));
  return new Uint8Array(Buffer.from(head + padding + tail, "latin1"));
}
