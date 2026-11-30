// Procedimiento seguro sobre las cuentas demo. Recibe el cliente de base de
// datos para poder usarse desde prisma/secure-demo-accounts.ts y probarse
// contra una base aislada. Nada de esto se ejecuta solo.
import type { PrismaClient, Prisma } from "../../generated/prisma/client";
import { hashPassword, verifyPassword } from "../password";
import { DEMO_EMAIL_DOMAINS, isDemoEmail } from "../demoMode";
import { generateRandomPassword } from "../secrets";

export class DemoSecurityError extends Error {}

const SECURED_ACTION = "DEMO_ACCOUNT_SECURED";

type Client = PrismaClient | Prisma.TransactionClient;

// La consulta solo preselecciona; decide isDemoEmail, la misma regla que usan
// el inicio de sesión y el panel.
const demoCandidates = {
  OR: DEMO_EMAIL_DOMAINS.map((domain) => ({
    email: { contains: domain, mode: "insensitive" as const },
  })),
};

async function findDemoAccounts(db: Client) {
  const users = await db.user.findMany({
    where: demoCandidates,
    select: {
      id: true,
      email: true,
      role: true,
      active: true,
      _count: { select: { sessions: true } },
    },
    orderBy: { email: "asc" },
  });
  return users.filter((u) => isDemoEmail(u.email));
}

// Bloquea las filas de administradores hasta el final de la transacción.
async function lockAdmins(tx: Prisma.TransactionClient) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE role = 'ADMIN' ORDER BY id FOR UPDATE`;
}

export async function inspectDemoAccounts(db: Client) {
  const demoAccounts = await findDemoAccounts(db);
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
  db: Client,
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
  const candidates = await findDemoAccounts(db);
  const hashes = new Map<string, string>();
  for (const { id } of candidates) {
    hashes.set(id, await hashPassword(generateRandomPassword()));
  }

  return db.$transaction(
    async (tx) => {
      // Bloquea las filas de administradores: nadie puede desactivar al
      // administrador verificado mientras esto corre.
      await lockAdmins(tx);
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

      const activeAdmins = await tx.user.findMany({
        where: { role: "ADMIN", active: true },
        select: { email: true },
      });
      if (!activeAdmins.some((a) => !isDemoEmail(a.email))) {
        throw new DemoSecurityError("La operación dejaría el sistema sin administrador real.");
      }
      return { secured };
    },
    { timeout: 30_000 },
  );
}

// Recuperación del acceso administrativo. Crea SIEMPRE una cuenta nueva:
// nunca asciende, reactiva ni cambia la contraseña de una existente, y nunca
// admite un correo demo. create-first-admin.ts sigue siendo la vía cuando no
// hay ningún administrador.
//
// Procede sin más si no queda ningún administrador real activo (todos son demo,
// o los reales están desactivados). Si los hay pero nadie puede entrar con
// ellos, quien ejecuta debe declararlo listando exactamente todas esas
// cuentas; queda registrado en la auditoría.
export async function createReplacementAdmin(
  db: PrismaClient,
  params: { name: string; email: string; lostAccessEmails?: string[] },
) {
  const email = params.email.trim().toLowerCase();
  const name = params.name.trim();
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isDemoEmail(email)) {
    throw new DemoSecurityError("Indica un nombre y un correo real (no de un dominio demo).");
  }
  const declared = new Set(
    (params.lostAccessEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean),
  );
  const password = generateRandomPassword();
  const passwordHash = await hashPassword(password);

  await db.$transaction(async (tx) => {
    // Serializa ejecuciones simultáneas de este procedimiento y los cambios de
    // administradores desde el panel.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(724001)`;
    await lockAdmins(tx);
    const admins = await tx.user.findMany({
      where: { role: "ADMIN" },
      select: { email: true, active: true },
    });
    if (admins.length === 0) {
      throw new DemoSecurityError("No hay administradores: usa prisma/create-first-admin.ts.");
    }
    const activeReal = admins
      .filter((a) => a.active && !isDemoEmail(a.email))
      .map((a) => a.email.trim().toLowerCase());
    if (activeReal.length > 0 && declared.size === 0) {
      throw new DemoSecurityError(
        "Hay administradores reales activos. Solo si nadie puede entrar con ninguno, decláralo con --lost-access listándolos todos.",
      );
    }
    if (declared.size !== activeReal.length || !activeReal.every((e) => declared.has(e))) {
      throw new DemoSecurityError(
        "--lost-access debe coincidir exactamente con todos los administradores reales activos.",
      );
    }
    if (
      await tx.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        select: { id: true },
      })
    ) {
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
        metadata: { declaredLostAccess: [...declared] },
      },
    });
  });

  return { email, password };
}
