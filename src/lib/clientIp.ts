// Dirección del cliente para el límite de intentos de ingreso.
//
// Solo se leen las cabeceras que pone Vercel (que sobrescribe las del cliente) y
// solo se aceptan valores que sean una IP válida: un texto cualquiera no puede
// usarse para elegir en qué contador cae un intento. Sin dirección fiable se
// devuelve null y el límite por IP no se aplica (el de correo sí): un cubo
// compartido "desconocido" dejaría fuera a todos por culpa de unos pocos.
import { isIP } from "net";

type HeaderReader = { get(name: string): string | null };

// En IPv6 cada cliente suele tener un bloque /64 entero: contar por dirección
// completa permitiría rotar direcciones sin límite. Se agrupa por el prefijo.
function ipv6Prefix(ip: string): string {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  if (ip.includes(".")) return ip;
  const [left, right] = ip.split("::");
  const head = left ? left.split(":") : [];
  const tail = right === undefined ? [] : right ? right.split(":") : [];
  const groups =
    right === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g || "0", 16).toString(16))
    .join(":")}::/64`;
}

export function normalizeClientIp(value: string | null | undefined): string | null {
  const ip = value?.trim().toLowerCase();
  if (!ip) return null;
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version === 6) return ipv6Prefix(ip);
  return null;
}

export function clientIpFromHeaders(headers: HeaderReader): string | null {
  const candidates = [
    headers.get("x-vercel-forwarded-for"),
    headers.get("x-real-ip"),
    headers.get("x-forwarded-for")?.split(",")[0],
  ];
  for (const candidate of candidates) {
    const ip = normalizeClientIp(candidate);
    if (ip) return ip;
  }
  return null;
}
