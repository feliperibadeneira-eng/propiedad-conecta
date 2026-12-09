// Dirección del cliente para el límite de intentos: reglas puras, sin base de datos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clientIpFromHeaders, normalizeClientIp } from "./clientIp";

function headers(values: Record<string, string>) {
  return { get: (name: string) => values[name.toLowerCase()] ?? null };
}

test("IPv4 válida se usa tal cual", () => {
  assert.equal(normalizeClientIp("203.0.113.7"), "203.0.113.7");
  assert.equal(normalizeClientIp("  203.0.113.7 "), "203.0.113.7");
});

test("lo que no es una IP se descarta, para que nadie elija su contador con texto libre", () => {
  for (const value of ["", "   ", "unknown", "203.0.113.999", "1.2.3", "a'; DROP TABLE x;--", "203.0.113.7, 10.0.0.1"]) {
    assert.equal(normalizeClientIp(value), null, JSON.stringify(value));
  }
  assert.equal(normalizeClientIp(null), null);
  assert.equal(normalizeClientIp(undefined), null);
});

test("IPv6: todas las direcciones de un mismo /64 comparten contador", () => {
  const a = normalizeClientIp("2001:db8:abcd:12:1111:2222:3333:4444");
  const b = normalizeClientIp("2001:DB8:ABCD:12::9");
  const c = normalizeClientIp("2001:db8:abcd:13::9");
  assert.equal(a, "2001:db8:abcd:12::/64");
  assert.equal(b, a);
  assert.notEqual(c, a);
});

test("IPv6 abreviada y con ceros", () => {
  assert.equal(normalizeClientIp("::1"), "0:0:0:0::/64");
  assert.equal(normalizeClientIp("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(normalizeClientIp("fe80::"), "fe80:0:0:0::/64");
});

test("IPv4 mapeada en IPv6 cuenta como la IPv4", () => {
  assert.equal(normalizeClientIp("::ffff:203.0.113.7"), "203.0.113.7");
});

test("se prefiere la cabecera de Vercel y se ignora una cabecera inválida", () => {
  assert.equal(
    clientIpFromHeaders(
      headers({
        "x-vercel-forwarded-for": "203.0.113.7",
        "x-real-ip": "198.51.100.1",
        "x-forwarded-for": "192.0.2.1, 10.0.0.1",
      }),
    ),
    "203.0.113.7",
  );
  assert.equal(
    clientIpFromHeaders(headers({ "x-vercel-forwarded-for": "basura", "x-real-ip": "198.51.100.1" })),
    "198.51.100.1",
  );
  assert.equal(clientIpFromHeaders(headers({ "x-forwarded-for": "192.0.2.1, 10.0.0.1" })), "192.0.2.1");
});

test("sin dirección fiable devuelve null", () => {
  assert.equal(clientIpFromHeaders(headers({})), null);
  assert.equal(clientIpFromHeaders(headers({ "x-forwarded-for": "no-es-ip" })), null);
});
