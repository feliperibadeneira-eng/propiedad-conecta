import { test } from "node:test";
import assert from "node:assert/strict";
import { detectReceiptType, parseReceiptFormFile, receiptResponse } from "./receiptFile";

// Solo importan las primeras posiciones: son las que identifican el formato.
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
const HTML = "<!doctype html><title>x</title>";

const bytes = (content: number[] | string) =>
  typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);

const file = (content: number[] | string, name: string, type: string) =>
  new File([bytes(content)], name, { type });

test("reconoce JPEG, PNG y WebP por su contenido y nada más", () => {
  assert.equal(detectReceiptType(bytes(JPEG)), "image/jpeg");
  assert.equal(detectReceiptType(bytes(PNG)), "image/png");
  assert.equal(detectReceiptType(bytes(WEBP)), "image/webp");

  for (const other of [SVG, HTML, "GIF89a", "%PDF-1.7", "RIFF0000WAVE", ""]) {
    assert.equal(detectReceiptType(bytes(other)), null, other);
  }
});

test("al subir, guarda el tipo del contenido y no el declarado", async () => {
  const parsed = await parseReceiptFormFile(file(PNG, "pago.jpg", "image/jpeg"));
  assert.equal(parsed?.mimeType, "image/png");
  assert.deepEqual([...parsed!.data], PNG);
});

test("al subir, rechaza lo que no es JPEG, PNG ni WebP aunque lo declare", async () => {
  for (const upload of [
    file(SVG, "pago.svg", "image/svg+xml"),
    file(SVG, "pago.png", "image/png"),
    file(HTML, "pago.jpg", "image/jpeg"),
    file("GIF89a", "pago.gif", "image/gif"),
  ]) {
    await assert.rejects(() => parseReceiptFormFile(upload), /JPG, PNG o WebP/, upload.name);
  }
});

test("al subir, conserva las comprobaciones anteriores", async () => {
  assert.equal(await parseReceiptFormFile(null), null);
  assert.equal(await parseReceiptFormFile(file([], "vacio.png", "image/png")), null);
  await assert.rejects(() => parseReceiptFormFile(file(PNG, "a.txt", "text/plain")), /imagen/);

  const huge = new Uint8Array(5 * 1024 * 1024 + 1);
  huge.set(PNG);
  await assert.rejects(
    () => parseReceiptFormFile(new File([huge], "grande.png", { type: "image/png" })),
    /5MB/,
  );
});

test("muestra una imagen reconocida con cabeceras restrictivas", async () => {
  const response = receiptResponse(bytes(JPEG), "comprobante-1");

  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.equal(
    response.headers.get("content-disposition"),
    'inline; filename="comprobante-1.jpg"',
  );
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.match(response.headers.get("content-security-policy")!, /default-src 'none'.*sandbox/);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], JPEG);
});

test("lo que no es una imagen reconocida solo se puede descargar", () => {
  for (const content of [SVG, HTML]) {
    const response = receiptResponse(bytes(content), "comprobante-2");

    assert.equal(response.headers.get("content-type"), "application/octet-stream");
    assert.equal(
      response.headers.get("content-disposition"),
      'attachment; filename="comprobante-2.bin"',
    );
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.match(response.headers.get("content-security-policy")!, /sandbox/);
  }
});
