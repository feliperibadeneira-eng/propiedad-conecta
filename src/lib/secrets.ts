import { randomBytes } from "crypto";

// 24 bytes aleatorios (192 bits) en base64url: 32 caracteres, dentro del
// límite de 72 bytes de bcrypt.
export function generateRandomPassword(): string {
  return randomBytes(24).toString("base64url");
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLocalDatabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    // ?host= puede redirigir la conexión fuera del host visible en la URL.
    if (parsed.searchParams.has("host")) return false;
    return LOCAL_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}
