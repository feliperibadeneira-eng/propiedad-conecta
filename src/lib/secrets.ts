import { randomBytes } from "crypto";

// 24 bytes aleatorios (192 bits) en base64url: 32 caracteres, dentro del
// límite de 72 bytes de bcrypt.
export function generateRandomPassword(): string {
  return randomBytes(24).toString("base64url");
}
