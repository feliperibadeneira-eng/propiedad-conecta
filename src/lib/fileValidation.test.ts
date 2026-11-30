// Validación de archivos subidos y cabeceras con las que se sirven. No usa
// base de datos.
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {
  detectFileType,
  FileValidationError,
  sanitizeFileName,
  validateAndProcessFile,
} from "./fileValidation";
import { EVIDENCE_MAX_FILE_BYTES, EVIDENCE_TYPES, IMAGE_TYPES } from "./fileRules";
import { parseImageFormFile } from "./imageUpload";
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
