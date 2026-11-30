// Procedimiento seguro sobre las cuentas demo. Recibe el cliente de base de
// datos para poder usarse desde prisma/secure-demo-accounts.ts y probarse
// contra una base aislada. Nada de esto se ejecuta solo.
import type { PrismaClient, Prisma } from "../../generated/prisma/client";
import { hashPassword, verifyPassword } from "../password";
import { DEMO_EMAIL_DOMAIN, isDemoEmail } from "../demoMode";
import { generateRandomPassword } from "../secrets";

export class DemoSecurityError extends Error {}

const SECURED_ACTION = "DEMO_ACCOUNT_SECURED";

const demoWhere = {
  email: { endsWith: DEMO_EMAIL_DOMAIN, mode: "insensitive" as const },
};

export async function inspectDemoAccounts(db: PrismaClient) {
  const demoAccounts = await db.user.findMany({
    where: demoWhere,
    select: {
      id: true,
      email: true,
      role: true,
      active: true,
      _count: { select: { sessions: true } },
    },
    orderBy: { email: "asc" },
  });
  const admins = await db.user.findMany({
    where: { role: "ADMIN" },
    select: { email: true, active: true },
  });
  const realAdmins = admins.filter((a) => !isDemoEmail(a.email));
  return {
    demoAccounts,
    realAdmins,
    activeRealAdmins: realAdmins.filter((a) => a.active),
    totalAdmins: admins.length,
  };
}

// "Acceso verificado" = las mismas credenciales que /login aceptaría, no la
// mera existencia de otra fila con rol ADMIN.
async function assertVerifiedAdmin(
  db: PrismaClient | Prisma.TransactionClient,
  email: string,
  password: string,
) {
  const normalized = email.trim().toLowerCase();
  if (isDemoEmail(normalized)) {
    throw new DemoSecurityError("El administrador de reemplazo no puede ser una cuenta demo.");
  }
  const admin = await db.user.findUnique({ where: { email: normalized } });
  if (
    !admin ||
    admin.role !== "ADMIN" ||
    !admin.active ||
    !(await verifyPassword(password, admin.passwordHash))
  ) {
    throw new DemoSecurityError(
      "No se pudo verificar el administrador: debe existir, estar activo, tener rol ADMIN y la contraseña correcta.",
    );
  }
  return admin;
}

// Cambia la contraseña de cada cuenta demo por una aleatoria que nadie
// conoce, la desactiva y borra sus sesiones. Todo o nada. Repetirlo no
// vuelve a tocar las cuentas ya aseguradas.
export async function secureDemoAccounts(
  db: PrismaClient,
  params: { verifiedAdminEmail: string; verifiedAdminPassword: string },
) {
  await assertVerifiedAdmin(db, params.verifiedAdminEmail, params.verifiedAdminPassword);

  // bcrypt es lento a propósito: los hashes se calculan antes de abrir la
  // transacción.
  const candidates = await db.user.findMany({ where: demoWhere, select: { id: true } });
  const hashes = new Map<string, string>();
  for (const { id } of candidates) {
    hashes.set(id, await hashPassword(generateRandomPassword()));
  }

  return db.$transaction(
    async (tx) => {
      // Bloquea las filas de administradores: nadie puede desactivar al
      // administrador verificado mientras esto corre.
      await tx.$queryRaw`SELECT id FROM "User" WHERE role = 'ADMIN' ORDER BY id FOR UPDATE`;
      const admin = await assertVerifiedAdmin(
        tx,
        params.verifiedAdminEmail,
        params.verifiedAdminPassword,
      );

      const secured: string[] = [];
      for (const [id, passwordHash] of hashes) {
        const user = await tx.user.findUniqueOrThrow({
          where: { id },
          select: { email: true, active: true, _count: { select: { sessions: true } } },
        });
        const alreadySecured = await tx.auditLog.findFirst({
          where: { action: SECURED_ACTION, entityId: id },
          select: { id: true },
        });
        if (alreadySecured && !user.active && user._count.sessions === 0) continue;

        await tx.user.update({ where: { id }, data: { passwordHash, active: false } });
        await tx.session.deleteMany({ where: { userId: id } });
        await tx.auditLog.create({
          data: {
            userId: admin.id,
            action: SECURED_ACTION,
            entityType: "User",
            entityId: id,
          },
        });
        secured.push(user.email);
      }

      const remaining = await tx.user.count({
        where: { role: "ADMIN", active: true, NOT: demoWhere },
      });
      if (remaining < 1) {
        throw new DemoSecurityError("La operación dejaría el sistema sin administrador real.");
      }
      return { secured };
    },
    { timeout: 30_000 },
  );
}

// Solo para el caso en que TODOS los administradores son cuentas demo:
// create-first-admin.ts se niega ahí (a propósito, y no se modifica). No toca
// ninguna cuenta existente. Con cualquier administrador real, se niega.
export async function createReplacementAdmin(
  db: PrismaClient,
  params: { name: string; email: string },
) {
  const email = params.email.trim().toLowerCase();
  const name = params.name.trim();
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isDemoEmail(email)) {
    throw new DemoSecurityError("Indica un nombre y un correo real (no del dominio demo).");
  }
  const password = generateRandomPassword();
  const passwordHash = await hashPassword(password);

  await db.$transaction(async (tx) => {
    // Serializa ejecuciones simultáneas de este mismo procedimiento.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(724001)`;
    const admins = await tx.user.findMany({ where: { role: "ADMIN" }, select: { email: true } });
    if (admins.length === 0) {
      throw new DemoSecurityError("No hay administradores: usa prisma/create-first-admin.ts.");
    }
    if (admins.some((a) => !isDemoEmail(a.email))) {
      throw new DemoSecurityError(
        "Ya existe un administrador real. Este paso solo aplica cuando todos son cuentas demo.",
      );
    }
    if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
      throw new DemoSecurityError("Ya existe una cuenta con ese correo; no se modificó.");
    }
    const created = await tx.user.create({
      data: { name, email, passwordHash, role: "ADMIN" },
    });
    await tx.auditLog.create({
      data: {
        userId: created.id,
        action: "REPLACEMENT_ADMIN_CREATED",
        entityType: "User",
        entityId: created.id,
      },
    });
  });

  return { email, password };
}
