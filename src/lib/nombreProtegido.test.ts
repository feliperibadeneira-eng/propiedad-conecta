// Candado de código fuente (sin base de datos): el nombre del comprador.
//
// El agente ve «Luis M...» mientras no tiene el contacto del comprador (ver
// contactAccess.ts). Esto solo es cierto si:
//  1. El comprador no puede escribir otro nombre en una solicitud: el nombre de la
//     solicitud sale siempre de su cuenta.
//  2. Los dos registros piden «Nombre(s)» y «Apellido(s)» por separado.
//  3. Las pantallas del agente no leen el nombre ni el apellido de la cuenta del
//     comprador por su cuenta: solo el nombre que ya trae protegido la compuerta.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SRC = path.resolve(import.meta.dirname, "..");
const read = (relative: string) => readFileSync(path.join(SRC, relative), "utf8");

function filesUnder(dir: string): string[] {
  return readdirSync(path.join(SRC, dir), { recursive: true })
    .map(String)
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => path.join(dir, f));
}

test("el formulario de solicitud no deja escribir el nombre: se muestra el de la cuenta", () => {
  const form = read("app/buscar/RequestForm.tsx");
  assert.doesNotMatch(form, /name="contactName"/, "no hay casilla de nombre");
  assert.match(form, /buyerName/, "muestra el nombre de la cuenta");
  assert.doesNotMatch(read("app/buscar/actions.ts"), /contactName/, "la acción no lee un nombre del formulario");
  assert.doesNotMatch(read("lib/validators/request.ts"), /contactName:\s*z\./, "el validador no admite un nombre");
});

test("la solicitud toma el nombre de la cuenta", () => {
  assert.match(read("lib/services/requests.ts"), /contactName:\s*buyerProfile\.user\.name/);
});

test("los registros y el perfil del agente piden «Nombre(s)» y «Apellido(s)» por separado", () => {
  for (const file of [
    "app/registro/RegisterForm.tsx",
    "app/agente/registro/RegisterForm.tsx",
    "app/dashboard/agent/profile/ProfileForm.tsx",
  ]) {
    const text = read(file);
    assert.match(text, /name="firstNames"/, `${file}: nombres`);
    assert.match(text, /name="lastNames"/, `${file}: apellidos`);
    assert.doesNotMatch(text, /name="name"/, `${file}: sin casilla de nombre completo`);
  }
});

test("las pantallas del agente no leen la cuenta del comprador", () => {
  const offenders: string[] = [];
  for (const file of filesUnder("app/dashboard/agent")) {
    // El perfil del propio agente sí maneja sus nombres y apellidos.
    if (file.includes(`${path.sep}profile${path.sep}`)) continue;
    const text = readFileSync(path.join(SRC, file), "utf8");
    if (/\b(firstNames|lastNames)\b/.test(text)) offenders.push(`${file}: lee nombres/apellidos`);
    if (/buyer\.user|request\.buyer|buyerUser/.test(text)) offenders.push(`${file}: lee la cuenta del comprador`);
  }
  assert.deepEqual(offenders, []);
});

test("el nombre del comprador solo se muestra al agente desde el que entrega la compuerta", () => {
  const allowed = new Set([
    path.join("app", "dashboard", "agent", "leads", "purchased", "page.tsx"),
    path.join("app", "dashboard", "agent", "leads", "purchased", "[id]", "page.tsx"),
  ]);
  const offenders = filesUnder("app/dashboard/agent").filter(
    (file) => /\bcontactName\b/.test(readFileSync(path.join(SRC, file), "utf8")) && !allowed.has(file),
  );
  assert.deepEqual(offenders, [], "un nombre nuevo en una pantalla del agente debe pasar por la compuerta");
});

test("los datos de «Mis leads» pasan por la compuerta, que incluye los nombres para protegerlos", () => {
  const leads = read("lib/services/leads.ts");
  assert.match(leads, /withAgentContactGate\(purchase\)/);
  assert.match(leads, /REQUEST_FOR_GATE/);
  // El detalle del marketplace ni siquiera carga el nombre del comprador.
  assert.match(leads, /omit:\s*\{\s*contactName:\s*true/);
});

test("el chat del agente protege el nombre en la lista y en el sondeo", () => {
  const chat = read("lib/services/conversation.ts");
  const listFn = chat.slice(chat.indexOf("export async function listMessagesForAgent"));
  assert.match(listFn.slice(0, 600), /maskBuyerNameForAgent/);
  const pollFn = chat.slice(chat.indexOf("export async function pollMessagesForAgent"));
  assert.match(pollFn.slice(0, 700), /maskBuyerNameForAgent/);
});

test("el panel del chat del agente adopta la versión del servidor de los mensajes que ya tenía", () => {
  // Tras «Ver contacto» la página se vuelve a generar con el nombre completo; sin esto el
  // chat ya abierto seguiría mostrando «Luis M...» hasta recargar.
  const panel = read("app/dashboard/agent/leads/purchased/[id]/ChatPanel.tsx");
  assert.match(panel, /fromServer\.get\(m\.id\)/);
});

test("«Mi perfil» del comprador solo deja cambiar los contactos: ni nombre ni correo de acceso", () => {
  const form = read("app/dashboard/buyer/perfil/BuyerContactForm.tsx");
  assert.match(form, /name="phone"/);
  assert.match(form, /name="contactPreference"/);
  for (const forbidden of ["name", "email", "firstNames", "lastNames", "contactName"]) {
    assert.doesNotMatch(form, new RegExp(`name="${forbidden}"`), `el formulario no tiene «${forbidden}»`);
  }
  const action = read("app/dashboard/buyer/perfil/actions.ts");
  assert.doesNotMatch(action, /formData\.get\("(name|email|firstNames|lastNames)"\)/);
  // El servicio que guarda no escribe ni el nombre ni el correo.
  const service = read("lib/services/buyerProfile.ts");
  assert.doesNotMatch(service, /\b(name|firstNames|lastNames|email)\s*:/);
});

test("«Mi perfil» del comprador se vuelve a montar con lo guardado (no usa reset)", () => {
  // Con `reset()` la lista de preferencia volvía a su valor anterior tras guardar.
  const form = read("app/dashboard/buyer/perfil/BuyerContactForm.tsx");
  assert.match(form, /key=\{`\$\{defaults\.phone\}\|\$\{defaults\.contactPreference\}`\}/);
  assert.doesNotMatch(form, /\.reset\(\)/);
});
