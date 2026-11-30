// Registro público: los dominios demo están reservados.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db";
import { generateRandomPassword } from "../secrets";
import { AuthError, registerAgent, registerBuyer } from "./authService";

const RUN = Date.now().toString(36);
const password = generateRandomPassword();

const buyer = (email: string) =>
  registerBuyer({
    firstName: "Persona",
    lastName: "Prueba",
    email,
    password,
    phone: "0990000000",
    contactConsent: true,
  });
const agent = (email: string) =>
  registerAgent({ name: "Agente Prueba", email, password, phone: "0990000000" });

const created = () =>
  prisma.user.findMany({
    where: { email: { startsWith: `alta-${RUN}` } },
    include: { buyerProfile: true, agentProfile: true },
  });

after(async () => {
  await prisma.user.deleteMany({ where: { email: { startsWith: `alta-${RUN}` } } });
  await prisma.$disconnect();
});

const RESERVED = [
  "@propiedadconecta.test",
  "@propertymatch.test",
  "@PropiedadConecta.TEST",
  "@PROPERTYMATCH.test",
  "@sub.propiedadconecta.test",
  "@a.b.propertymatch.test",
  "@propiedadconecta.test.",
  "@propertymatch.test  ",
];

for (const [kind, register] of [["comprador", buyer], ["agente", agent]] as const) {
  test(`el registro de ${kind} rechaza ambos dominios demo y sus variantes`, async () => {
    for (const [i, domain] of RESERVED.entries()) {
      await assert.rejects(
        register(`  alta-${RUN}-${kind}-${i}${domain}`),
        (e: unknown) => e instanceof AuthError && /reservado/.test(e.message),
        domain,
      );
    }
    assert.equal((await created()).length, 0);
  });
}

test("el rechazo no depende de que la demo esté encendida", async () => {
  const previous = process.env.DEMO_MODE;
  process.env.DEMO_MODE = "on";
  try {
    await assert.rejects(buyer(`alta-${RUN}-demo@propiedadconecta.test`), /reservado/);
  } finally {
    if (previous === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = previous;
  }
});

// Fuera de una petición web, el registro llega hasta crear la sesión (que
// necesita cookies) y falla ahí: la cuenta ya quedó creada, así que superó la
// comprobación del dominio.
const afterAccount = (e: unknown) =>
  !(e instanceof AuthError) && /request scope/.test(String((e as Error).message));

test("los correos normales, incluidos los parecidos, se registran", async () => {
  const domains = [
    "@gmail.com",
    "@empresa.com.ec",
    "@propertymatch.com",
    "@propiedadconecta.com",
    "@notpropertymatch.test",
    "@propiedadconecta.test.example.com",
    "@test.local",
  ];
  for (const [i, domain] of domains.entries()) {
    await assert.rejects(buyer(`alta-${RUN}-b${i}${domain}`), afterAccount, domain);
    await assert.rejects(agent(`alta-${RUN}-a${i}${domain}`), afterAccount, domain);
  }
  const users = await created();
  assert.equal(users.length, domains.length * 2);
  assert.ok(users.every((u) => (u.role === "BUYER" ? u.buyerProfile : u.agentProfile)));
});
