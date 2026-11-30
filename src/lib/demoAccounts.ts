import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { isDemoModeEnabled } from "@/lib/devFeatures";
import { generateRandomPassword } from "@/lib/secrets";

// Emails fijos y reservados para /demo (dominio .test, no registrable de
// verdad). NO incluye ADMIN a propósito: ese rol tiene poder real sobre
// datos reales (aprobar compras de crédito, editar métodos de pago,
// activar/desactivar usuarios), así que no existe una versión "de mentira"
// segura de dárselo a un visitante anónimo con un solo click.
export const DEMO_EMAILS = {
  BUYER: "demo-comprador@propiedadconecta.test",
  AGENT: "demo-agente@propiedadconecta.test",
} as const;

const DEMO_NAMES: Record<keyof typeof DEMO_EMAILS, string> = {
  BUYER: "Comprador Demo",
  AGENT: "Agente Demo",
};

// Reemplaza la dependencia de `npm run db:seed` (destructivo): busca la
// cuenta demo y, si no existe, la crea — upsert por email/userId, así que
// es idempotente. La cuenta nace con una contraseña aleatoria que nadie
// conoce: /demo inicia la sesión directamente, sin contraseña.
export async function ensureDemoUser(role: keyof typeof DEMO_EMAILS) {
  if (!(await isDemoModeEnabled())) {
    throw new Error("El modo demo está deshabilitado en este entorno.");
  }
  const email = DEMO_EMAILS[role];

  const user = await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      name: DEMO_NAMES[role],
      passwordHash: await hashPassword(generateRandomPassword()),
      role,
    },
  });

  if (role === "BUYER") {
    await prisma.buyerProfile.upsert({
      where: { userId: user.id },
      update: {},
      create: { userId: user.id },
    });
  } else {
    await prisma.agentProfile.upsert({
      where: { userId: user.id },
      update: {},
      create: { userId: user.id },
    });
  }

  return user;
}
