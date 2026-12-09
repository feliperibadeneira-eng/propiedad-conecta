// Validación de archivos subidos y cabeceras con las que se sirven. No usa
// base de datos.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { createCipheriv } from "node:crypto";
import {
  detectFileType,
  FileValidationError,
  sanitizeFileName,
  validateAndProcessFile,
} from "./fileValidation";
import { EVIDENCE_MAX_FILE_BYTES, EVIDENCE_TYPES, IMAGE_TYPES } from "./fileRules";
import { parseImageFormFile } from "./imageUpload";
import { parsePropertyPhotos } from "./services/propertyImages";
import { secureFileResponse } from "./secureFileResponse";
import { sampleImage, samplePdf } from "./testFiles";

const rules = { allowed: EVIDENCE_TYPES, maxBytes: EVIDENCE_MAX_FILE_BYTES };
const run = (bytes: Uint8Array, fileName: string, declaredType: string) =>
  validateAndProcessFile({ bytes, fileName, declaredType }, rules);
const text = (s: string) => new Uint8Array(Buffer.from(s));

test("acepta JPEG, PNG, WebP y PDF válidos", async () => {
  const cases = [
    [await sampleImage("jpeg"), "a.jpg", "image/jpeg"],
    [await sampleImage("jpeg"), "A.JPEG", "image/jpeg"],
    [await sampleImage("png"), "a.png", "image/png"],
    [await sampleImage("webp"), "a.webp", "image/webp"],
    [samplePdf(), "a.pdf", "application/pdf"],
  ] as const;
  for (const [bytes, name, type] of cases) {
    const result = await run(bytes, name, type);
    assert.equal(result.mimeType, type);
    assert.equal(detectFileType(result.data), type);
    assert.match(result.sha256, /^[0-9a-f]{64}$/);
  }
});

test("rechaza formatos no permitidos aunque se disfracen", async () => {
  const forbidden: [Uint8Array, string, string][] = [
    [text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "a.svg", "image/svg+xml"],
    [text("<svg onload=alert(1)>"), "a.png", "image/png"],
    [text("<!doctype html><script>alert(1)</script>"), "a.html", "text/html"],
    [text("<!doctype html>"), "a.jpg", "image/jpeg"],
    [text('<?xml version="1.0"?><a/>'), "a.xml", "application/xml"],
    [new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), "a.docx", "application/vnd.openxmlformats"],
    [new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), "a.zip", "application/zip"],
    [new Uint8Array([0x4d, 0x5a, 0x90, 0]), "a.exe", "application/octet-stream"],
    [new Uint8Array([0x49, 0x44, 0x33, 3]), "a.mp3", "audio/mpeg"],
    [new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]), "a.mp4", "video/mp4"],
    [await sampleImage("gif"), "a.gif", "image/gif"],
  ];
  for (const [bytes, name, type] of forbidden) {
    await assert.rejects(run(bytes, name, type), FileValidationError, name);
  }
});

test("detecta discrepancias entre extensión, tipo declarado y firma", async () => {
  const png = await sampleImage("png");
  await assert.rejects(run(png, "a.jpg", "image/png"), /extensión/);
  await assert.rejects(run(png, "a.png", "image/jpeg"), /tipo declarado/);
  await assert.rejects(run(png, "a.png", ""), /tipo declarado/);
  await assert.rejects(run(png, "sin-extension", "image/png"), /extensión/);
  await assert.rejects(run(samplePdf(), "a.png", "image/png"), FileValidationError);
});

test("rechaza imágenes con firma válida pero contenido dañado", async () => {
  const fake = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3, 4]);
  await assert.rejects(run(fake, "a.jpg", "image/jpeg"), FileValidationError);
});

test("rechaza imágenes con demasiados píxeles", async () => {
  const huge = await sampleImage("png", 6500); // 42 megapíxeles
  await assert.rejects(run(huge, "a.png", "image/png"), FileValidationError);
});

test("recodificar elimina metadatos y contenido añadido al final", async () => {
  const withExif = await sharp(await sampleImage("jpeg"))
    .withExif({ IFD0: { Copyright: "dato-privado" } })
    .jpeg()
    .toBuffer();
  const polyglot = Buffer.concat([withExif, Buffer.from("<script>alert(1)</script>")]);
  const result = await run(new Uint8Array(polyglot), "a.jpg", "image/jpeg");
  const output = result.data.toString("latin1");
  assert.ok(!output.includes("<script>"));
  assert.ok(!output.includes("dato-privado"));
  assert.equal((await sharp(result.data).metadata()).exif, undefined);
});

test("una imagen que crece al recodificarse se comprime más antes de rechazarla", async () => {
  const noise = { type: "gaussian", mean: 128, sigma: 40 } as const;
  const original = await sharp({
    create: { width: 300, height: 300, channels: 3, background: "#808080", noise },
  })
    .jpeg({ quality: 60 })
    .toBuffer();
  const smaller = await sharp(original).jpeg({ quality: 70 }).toBuffer();
  const bigger = await sharp(original).jpeg({ quality: 90 }).toBuffer();
  assert.ok(smaller.byteLength < bigger.byteLength);

  const input = { bytes: new Uint8Array(original), fileName: "a.jpg", declaredType: "image/jpeg" };
  const maxBytes = Math.max(smaller.byteLength, original.byteLength);
  assert.ok(bigger.byteLength > maxBytes);
  const result = await validateAndProcessFile(input, { allowed: IMAGE_TYPES, maxBytes });
  assert.ok(result.data.byteLength <= maxBytes);
});

test("rechaza PDF con contenido activo, también si el nombre va escapado", async () => {
  for (const body of [
    "/OpenAction << /S /JavaScript /JS (app.alert(1)) >>",
    "/OpenAction << /S /J#61vaScript >>",
    "/AA << /S /Launch >>",
    "/Names << /EmbeddedFiles 2 0 R >>",
  ]) {
    await assert.rejects(run(samplePdf(body), "a.pdf", "application/pdf"), /activos/, body);
  }
});

const PDF_RULES = { allowed: ["application/pdf"] as const, maxBytes: EVIDENCE_MAX_FILE_BYTES };

// PDF con un flujo comprimido simulado: bytes pseudoaleatorios reproducibles.
function pdfWithStream(content: Buffer): Uint8Array {
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n"),
      content,
      Buffer.from("\nendstream\nendobj\n%%EOF\n"),
    ]),
  );
}
function noise(size: number, seed: number): Buffer {
  const key = Buffer.alloc(32, seed % 251);
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(seed);
  return createCipheriv("aes-256-ctr", key, iv).update(Buffer.alloc(size));
}
const checkPdf = (bytes: Uint8Array) =>
  validateAndProcessFile(
    { bytes, fileName: "a.pdf", declaredType: "application/pdf" },
    PDF_RULES,
  );

test("no rechaza PDF legítimos por su contenido binario", async () => {
  // 200 archivos de 256KB y 30 de 9MB: antes se rechazaba cerca del 40% de
  // los grandes.
  for (let i = 0; i < 200; i++) await checkPdf(pdfWithStream(noise(256 * 1024, i)));
  for (let i = 0; i < 30; i++) await checkPdf(pdfWithStream(noise(9 * 1024 * 1024, 1000 + i)));
});

test("las secuencias cortas sueltas en contenido binario no bastan", async () => {
  for (const sample of [
    "/JS\x00\x91\x02\x03",
    "/JS(\x8f\x01\x02\x03",
    "/JS<\x01\x02",
    "/JS\x9c\x11",
    "x/XFA\x9b\x00",
    "/XFA(\x01",
    "/J#53\x88",
  ]) {
    await assert.doesNotReject(checkPdf(pdfWithStream(Buffer.from(sample, "latin1"))), sample);
  }
});

test("sigue rechazando cada forma válida de declarar contenido activo", async () => {
  for (const body of [
    "/JS (app.alert(1))",
    "/JS(x)",
    "/JS ()",
    "/JS (\\141pp)",
    "/JS <feff0061>",
    "/JS 12 0 R",
    "/JS\r\n% comentario\r\n(app.alert(1))",
    "/JS (\xfe\xff\x00a)",
    "/JS (\xef\xbb\xbfalert)",
    "/J#53 (alert)",
    "/XFA 3 0 R",
    "/XFA [(preamble) 4 0 R]",
    "/XFA[ 4 0 R ]",
    "/JavaScript",
    "/Java#53cript",
    "/Launch",
    "/EmbeddedFile",
    "/EmbeddedFiles 2 0 R",
    "/RichMedia",
  ]) {
    await assert.rejects(checkPdf(samplePdf(body)), /activos/, body);
  }
  // También dentro de contenido binario si el nombre es largo.
  await assert.rejects(checkPdf(pdfWithStream(Buffer.from("\x00/JavaScript\x00"))), /activos/);
});

test("rechaza un PDF truncado", async () => {
  await assert.rejects(run(text("%PDF-1.4\n1 0 obj"), "a.pdf", "application/pdf"), /incompleto/);
});

test("límite de 10MB por archivo", async () => {
  const exact = samplePdf("", EVIDENCE_MAX_FILE_BYTES);
  assert.equal((await run(exact, "a.pdf", "application/pdf")).data.byteLength, EVIDENCE_MAX_FILE_BYTES);
  const over = samplePdf("", EVIDENCE_MAX_FILE_BYTES + 1);
  await assert.rejects(run(over, "a.pdf", "application/pdf"), /10MB/);
  await assert.rejects(run(new Uint8Array(0), "a.pdf", "application/pdf"), /vacío/);
});

test("el nombre original queda saneado", () => {
  assert.equal(sanitizeFileName("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFileName("C:\\x\\factura.pdf"), "factura.pdf");
  assert.equal(sanitizeFileName('a"b\r\n<c>\u202Efdp.exe'), "abcfdp.exe");
  assert.equal(sanitizeFileName("   "), "archivo");
  const long = sanitizeFileName(`${"a".repeat(300)}.pdf`);
  assert.equal(long.length, 120);
  assert.ok(long.endsWith(".pdf"));
});

// ---------- Comprobantes y fotos ----------

test("los comprobantes solo admiten JPEG, PNG o WebP", async () => {
  const ok = new File([await sampleImage("png")], "c.png", { type: "image/png" });
  assert.equal((await parseImageFormFile(ok))?.mimeType, "image/png");
  assert.deepEqual([...IMAGE_TYPES], ["image/jpeg", "image/png", "image/webp"]);

  const rejected = [
    new File([samplePdf()], "c.pdf", { type: "application/pdf" }),
    new File(["<svg><script/></svg>"], "c.svg", { type: "image/svg+xml" }),
    new File(["<svg><script/></svg>"], "c.png", { type: "image/png" }),
    new File([await sampleImage("gif")], "c.gif", { type: "image/gif" }),
    new File([new Uint8Array(5 * 1024 * 1024 + 1)], "c.jpg", { type: "image/jpeg" }),
  ];
  for (const file of rejected) {
    await assert.rejects(parseImageFormFile(file), Error, file.name);
  }
  assert.equal(await parseImageFormFile(null), null);
});

// ---------- Compatibilidad de fotos y QR ----------

const asFile = (bytes: Uint8Array<ArrayBuffer>, name: string, type: string) =>
  new File([bytes], name, { type });
const qr = (file: File) => parseImageFormFile(file, { compatible: true, acceptGif: true });

test("fotos y QR aceptan imágenes mal nombradas; decide el contenido", async () => {
  const png = await sampleImage("png");
  for (const [name, type] of [
    ["foto.jpg", "image/jpeg"],
    ["foto.jfif", "image/jpeg"],
    ["sin-extension", "image/png"],
  ]) {
    const [photo] = await parsePropertyPhotos([asFile(png, name, type)]);
    assert.equal(photo.mimeType, "image/png", name);
    assert.equal((await qr(asFile(png, name, type)))?.mimeType, "image/png", name);
    // El comprobante de pago sigue siendo estricto.
    await assert.rejects(parseImageFormFile(asFile(png, name, type)), FileValidationError, name);
  }
});

test("el QR sigue admitiendo GIF, convertido a PNG", async () => {
  const gif = await sampleImage("gif");
  const result = await qr(asFile(gif, "qr.gif", "image/gif"));
  assert.equal(result?.mimeType, "image/png");
  assert.equal(detectFileType(result!.data), "image/png");
  await assert.rejects(parseImageFormFile(asFile(gif, "c.gif", "image/gif")), Error);
  await assert.rejects(parsePropertyPhotos([asFile(gif, "f.gif", "image/gif")]), Error);
});

test("la compatibilidad no admite contenido peligroso ni ajeno a imágenes", async () => {
  const svg = new Uint8Array(Buffer.from("<svg onload=alert(1)>"));
  const gifLike = new Uint8Array(Buffer.from("GIF89a<script>alert(1)</script>"));
  const png = await sampleImage("png");
  for (const file of [
    asFile(svg, "qr.svg", "image/svg+xml"),
    asFile(svg, "qr.png", "image/png"),
    asFile(gifLike, "qr.gif", "image/gif"),
    asFile(new Uint8Array(samplePdf()), "qr.png", "image/png"),
    asFile(png, "x.png", "text/html"),
    asFile(png, "x.png", ""),
  ]) {
    await assert.rejects(qr(file), Error, `${file.name} ${file.type}`);
    await assert.rejects(parsePropertyPhotos([file]), Error, `${file.name} ${file.type}`);
  }
});

// ---------- Entrega ----------

test("las imágenes se entregan con cabeceras restrictivas", async () => {
  const response = secureFileResponse(await sampleImage("png"), "foto.png");
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.match(response.headers.get("content-disposition")!, /^inline/);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("content-security-policy")!, /default-src 'none'.*sandbox/);
});

test("un PDF nunca se muestra inline", () => {
  const response = secureFileResponse(samplePdf(), "informe ñ.pdf");
  assert.match(response.headers.get("content-disposition")!, /^attachment/);
  assert.match(response.headers.get("content-disposition")!, /filename\*=UTF-8''informe%20%C3%B1\.pdf/);
});

test("un archivo antiguo no reconocido (p. ej. SVG) solo se descarga como binario", () => {
  const response = secureFileResponse(text("<svg><script>alert(1)</script></svg>"), "viejo");
  assert.equal(response.headers.get("content-type"), "application/octet-stream");
  assert.match(response.headers.get("content-disposition")!, /^attachment/);
});
