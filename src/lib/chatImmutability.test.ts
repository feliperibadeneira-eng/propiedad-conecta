// Candado de integridad del chat: lo que se escribe en una conversación no se
// edita ni se borra desde la aplicación.
//
// Estas pruebas leen el código fuente (no usan la base de datos). Si alguien
// añade en el futuro una ruta que modifique mensajes, o un borrado que arrastre
// conversaciones, esta prueba falla y obliga a decidirlo a propósito. No
// sustituye a un candado en la base de datos: protege de cambios de código, no
// de quien tenga acceso directo a la base.
//
// Alcance: el código de la aplicación (`src/`). Los scripts de desarrollo y la
// siembra (`prisma/seed.ts`) vacían una base LOCAL y no se ejecutan en producción.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function sourceFiles(): { file: string; text: string }[] {
  return readdirSync(path.join(ROOT, "src"), { recursive: true })
    .map(String)
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .filter((f) => !f.split(path.sep).includes("generated"))
    .map((f) => ({ file: path.join("src", f), text: readFileSync(path.join(ROOT, "src", f), "utf8") }));
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

// Modelos cuyo borrado arrastra, directa o indirectamente, a los mensajes: se
// calcula con las reglas `onDelete: Cascade` del esquema, así que sigue siendo
// cierto si el esquema cambia.
function modelsThatCascadeIntoMessages(): string[] {
  const schema = readFileSync(path.join(ROOT, "prisma", "schema.prisma"), "utf8");
  const edges: { child: string; parent: string }[] = []; // al borrar `parent` se borra `child`
  let current = "";
  for (const line of schema.split("\n")) {
    const model = line.match(/^model\s+(\w+)\s*\{/);
    if (model) current = model[1];
    const rel = line.match(/^\s*\w+\s+(\w+)\??\s+@relation\(([^)]*)\)/);
    if (current && rel && /onDelete:\s*Cascade/.test(rel[2])) edges.push({ child: current, parent: rel[1] });
  }
  const reached = new Set(["ConversationMessage"]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of edges) {
      if (reached.has(e.child) && !reached.has(e.parent)) {
        reached.add(e.parent);
        grew = true;
      }
    }
  }
  return [...reached];
}

test("ningún código de la aplicación edita ni borra mensajes o conversaciones", () => {
  const forbidden = /\b(conversationMessage|conversation)\s*\.\s*(update|updateMany|upsert|delete|deleteMany)\b/g;
  const offenders: string[] = [];
  for (const { file, text } of sourceFiles()) {
    for (const m of text.matchAll(forbidden)) {
      const tail = text.slice(m.index!, m.index! + 400);
      // Única excepción: marcar como leído. Solo toca `readAt`, y solo de los
      // mensajes del otro participante (el filtro lo cubren las pruebas de conversación).
      const isMarkRead =
        file === path.join("src", "lib", "services", "conversation.ts") &&
        m[1] === "conversationMessage" &&
        m[2] === "updateMany" &&
        /^conversationMessage\s*\.\s*updateMany\(\{[\s\S]*?\bdata:\s*\{\s*readAt:\s*new Date\(\)\s*\}\s*,?\s*\}\)/.test(tail);
      if (!isMarkRead) offenders.push(`${file}: ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, [], "Se encontró código que modifica o borra el chat:\n" + offenders.join("\n"));
});

test("solo el servicio de conversaciones crea mensajes", () => {
  const offenders = sourceFiles()
    .filter(({ file }) => file !== path.join("src", "lib", "services", "conversation.ts"))
    .filter(({ text }) => /\bconversationMessage\s*\.\s*(create|createMany|createManyAndReturn)\b/.test(text))
    .map(({ file }) => file);
  assert.deepEqual(offenders, [], "Otros archivos crean mensajes: " + offenders.join(", "));
});

// Compartir una propiedad debe dejar siempre el mensaje en el chat con la copia de
// lo compartido; es lo que el administrador revisa si hay una devolución. Por eso
// solo el servicio de conversaciones puede llamar a shareProperty (que por sí sola
// registra «compartida» pero no deja mensaje ni copia), y solo propertyShares.ts
// puede crear esos registros. Una pantalla nueva que compartiera por su cuenta
// haría que el administrador no viera lo compartido.
const SHARE_CALL = /\bshareProperty\s*\(/;
const SHARE_CREATE = /\bpropertyShare\s*\.\s*(create|createMany|createManyAndReturn|upsert)\b/;

test("compartir una propiedad pasa siempre por el servicio que deja mensaje y copia", () => {
  const conversation = path.join("src", "lib", "services", "conversation.ts");
  const shares = path.join("src", "lib", "services", "propertyShares.ts");
  const callers = sourceFiles()
    .filter(({ file }) => file !== conversation && file !== shares)
    .filter(({ text }) => SHARE_CALL.test(text))
    .map(({ file }) => file);
  assert.deepEqual(callers, [], "Estos archivos llaman a shareProperty sin dejar mensaje ni copia: " + callers.join(", "));

  const creators = sourceFiles()
    .filter(({ file }) => file !== shares)
    .filter(({ text }) => SHARE_CREATE.test(text))
    .map(({ file }) => file);
  assert.deepEqual(creators, [], "Estos archivos crean «propiedad compartida» por su cuenta: " + creators.join(", "));
});

test("el candado de compartir detecta lo que debe", () => {
  assert.ok(SHARE_CALL.test("await shareProperty(agent.id, lead.id, p.id)"));
  assert.ok(SHARE_CREATE.test("await tx.propertyShare.create({ data })"));
  assert.ok(SHARE_CREATE.test("await prisma.propertyShare.upsert({})"));
  assert.ok(!SHARE_CREATE.test("await prisma.propertyShare.findMany({})"));
  assert.ok(!SHARE_CALL.test("await sendPropertyShareMessage({})"));
});

test("ningún borrado de la aplicación puede arrastrar conversaciones por cascada", () => {
  const models = modelsThatCascadeIntoMessages();
  // Si el esquema dejara de arrastrar mensajes, esta prueba no estaría vigilando nada.
  assert.ok(models.includes("Conversation") && models.includes("LeadPurchase"), `cascada inesperada: ${models}`);

  const delegates = models.map(lowerFirst).join("|");
  const deletes = new RegExp(`\\.(${delegates})\\s*\\.\\s*(delete|deleteMany)\\b`, "g");
  const rawDeletes = new RegExp(`(DELETE\\s+FROM|TRUNCATE(?:\\s+TABLE)?)\\s+"?(${models.join("|")})"?`, "gi");
  const offenders: string[] = [];
  for (const { file, text } of sourceFiles()) {
    for (const m of text.matchAll(deletes)) offenders.push(`${file}: ${m[0]}`);
    for (const m of text.matchAll(rawDeletes)) offenders.push(`${file}: ${m[0]}`);
  }
  assert.deepEqual(
    offenders,
    [],
    `Borrar estos registros borraría también el chat (${models.join(", ")}):\n` + offenders.join("\n"),
  );
});

test("ninguna instrucción SQL directa toca las tablas del chat", () => {
  const touchesChat = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE|DROP\s+TABLE)\s+"?(ConversationMessage|Conversation)"?/gi;
  const offenders: string[] = [];
  for (const { file, text } of sourceFiles()) {
    for (const m of text.matchAll(touchesChat)) offenders.push(`${file}: ${m[0]}`);
  }
  assert.deepEqual(offenders, [], "SQL directo sobre el chat:\n" + offenders.join("\n"));
});

test("el candado detecta lo que debe: un borrado y una edición de mensajes", () => {
  // Comprobación de la propia prueba: sin esto, un cambio en la expresión podría
  // dejarla sin vigilar nada y nadie lo notaría.
  const forbidden = /\b(conversationMessage|conversation)\s*\.\s*(update|updateMany|upsert|delete|deleteMany)\b/g;
  assert.equal([..."await tx.conversationMessage.update({})".matchAll(forbidden)].length, 1);
  assert.equal([..."await prisma.conversation.deleteMany()".matchAll(forbidden)].length, 1);
  assert.equal([..."await prisma.conversationMessage.findMany()".matchAll(forbidden)].length, 0);
});
