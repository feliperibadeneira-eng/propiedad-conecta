// Registro público: los dominios demo están reservados.
import "dotenv/config";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db";
import { generateRandomPassword } from "../secrets";
import { AuthError, registerAgent, registerBuyer } from "./authService";
import { buyerRegisterSchema, agentRegisterSchema } from "../validators/auth";

const RUN = Date.now().toString(36);
const password = generateRandomPassword();

const buyer = (email: string) =>
  registerBuyer({
    firstNames: "Persona",
    lastNames: "Prueba",
    email,
    password,
    phone: "0990000000",
    contactConsent: true,
  });
const agent = (email: string) =>
  registerAgent({ firstNames: "Agente", lastNames: "Prueba", email, password, phone: "0990000000" });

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

test("el registro guarda nombres y apellidos por separado, y el nombre completo unido", async () => {
  await assert.rejects(
    registerBuyer({
      firstNames: "María Fernanda",
      lastNames: "Ortiz Vega",
      email: `alta-${RUN}-nombres-b@gmail.com`,
      password,
      phone: "0990000000",
      contactConsent: true,
    }),
    afterAccount,
  );
  await assert.rejects(
    registerAgent({
      firstNames: "Carlos",
      lastNames: "Andrade",
      email: `alta-${RUN}-nombres-a@gmail.com`,
      password,
      phone: "0990000000",
    }),
    afterAccount,
  );
  const users = await prisma.user.findMany({ where: { email: { startsWith: `alta-${RUN}-nombres` } } });
  const byRole = Object.fromEntries(users.map((u) => [u.role, u]));
  assert.equal(byRole.BUYER.firstNames, "María Fernanda");
  assert.equal(byRole.BUYER.lastNames, "Ortiz Vega");
  assert.equal(byRole.BUYER.name, "María Fernanda Ortiz Vega");
  assert.equal(byRole.AGENT.firstNames, "Carlos");
  assert.equal(byRole.AGENT.lastNames, "Andrade");
  assert.equal(byRole.AGENT.name, "Carlos Andrade");
});

// ---------- Validación de «Nombre(s)» y «Apellido(s)» (sin base de datos) ----------

const buyerInput = (names: { firstNames?: string; lastNames?: string }) => ({
  firstNames: "Luis",
  lastNames: "Morales",
  email: "luis@gmail.com",
  password: "una-clave-larga",
  phone: "0991234567",
  contactConsent: true as const,
  ...names,
});

test("ambas casillas son obligatorias, para el comprador y para el agente", () => {
  assert.equal(buyerRegisterSchema.safeParse(buyerInput({ lastNames: "" })).success, false);
  assert.equal(buyerRegisterSchema.safeParse(buyerInput({ firstNames: "" })).success, false);
  assert.equal(buyerRegisterSchema.safeParse(buyerInput({ lastNames: "   " })).success, false);
  const agentInput = { firstNames: "Carlos", lastNames: "", email: "c@gmail.com", password: "una-clave-larga", phone: "0991234567" };
  assert.equal(agentRegisterSchema.safeParse(agentInput).success, false);
  assert.equal(agentRegisterSchema.safeParse({ ...agentInput, lastNames: "Andrade" }).success, true);
});

test("acepta nombres y apellidos compuestos, con tildes, eñe, guion y apóstrofo", () => {
  for (const [firstNames, lastNames] of [
    ["María Fernanda", "Ortiz Vega"],
    ["José", "de la Torre"],
    ["Ana", "Ñúñez"],
    ["Jean-Paul", "O'Brien"],
  ]) {
    assert.equal(buyerRegisterSchema.safeParse(buyerInput({ firstNames, lastNames })).success, true, `${firstNames} ${lastNames}`);
  }
});

test("quita espacios de más al guardar", () => {
  const parsed = buyerRegisterSchema.parse(buyerInput({ firstNames: "  Ana   María ", lastNames: " Pérez  Soto " }));
  assert.equal(parsed.firstNames, "Ana María");
  assert.equal(parsed.lastNames, "Pérez Soto");
});

test("solo letras: no se pueden escribir teléfonos, correos ni enlaces en el nombre", () => {
  for (const bad of ["Luis 0991234567", "luis@gmail.com", "www.sitio.com", "Luis_99", "<b>Luis</b>", "Luis/Pedro"]) {
    assert.equal(buyerRegisterSchema.safeParse(buyerInput({ firstNames: bad })).success, false, `nombres: ${bad}`);
    assert.equal(buyerRegisterSchema.safeParse(buyerInput({ lastNames: bad })).success, false, `apellidos: ${bad}`);
  }
});
