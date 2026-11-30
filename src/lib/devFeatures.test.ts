// Las funciones de desarrollo exigen demostrar la base de datos. Se prueban en
// directo y a través de un túnel en localhost (un reenviador TCP).
import "dotenv/config";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { isDemoModeEnabled, isLocalStorageAllowed } from "./devFeatures";
import { isProvenLocalDatabase, prisma } from "./db";
import { requireLocalDatabase } from "./testHelpers";
import { openTunnel } from "./testTunnel";

const URL_ = process.env.DATABASE_URL!;
let tunnel: Awaited<ReturnType<typeof openTunnel>>;
before(async () => {
  await requireLocalDatabase();
  tunnel = await openTunnel(URL_);
});
after(async () => {
  tunnel?.close();
  await prisma.$disconnect();
});

const devEnv = { NODE_ENV: "test", DEMO_MODE: "on", DATABASE_URL: URL_ };

test("en directo la base se demuestra y las funciones pueden encenderse", async () => {
  assert.equal(await isProvenLocalDatabase(), true);
  assert.equal(await isDemoModeEnabled(devEnv), true);
  assert.equal(await isLocalStorageAllowed(devEnv), true);
});

// Intenta usar cada función de desarrollo, y una escritura normal, desde otro
// proceso conectado a `url`.
const ATTEMPTS = `
  (async () => {
    const load = async (path) => { const m = await import(path); return m.default ?? m; };
    const db = await load("./src/lib/db.ts");
    const dev = await load("./src/lib/devFeatures.ts");
    const storage = await load("./src/lib/storage/index.ts");
    const demo = await load("./src/lib/demoAccounts.ts");
    const auth = await load("./src/lib/services/authService.ts");
    const outcome = async (fn) => { try { await fn(); return "permitido"; } catch (e) { return "rechazado"; } };
    console.log("RESULTADO " + JSON.stringify({
      prueba: await db.isProvenLocalDatabase(),
      demo: await dev.isDemoModeEnabled(),
      almacenamiento: await storage.isEvidenceStorageAvailable(),
      cuentaDemo: await outcome(() => demo.ensureDemoUser("AGENT")),
      cargaLocal: await outcome(() => storage.getEvidenceStorage()),
      registro: await outcome(() => auth.registerBuyer({ firstName: "a", lastName: "b",
        email: "tunel-app@test.local", password: "x".repeat(20), phone: "0990000000", contactConsent: true })),
      escritura: await outcome(() => db.prisma.analyticsEvent.deleteMany({ where: { id: "no-existe" } })),
    }));
    await db.prisma.$disconnect();
  })();`;

function attempt(url: string, mode: "pruebas" | "desarrollo" | "producción") {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: url,
    DEMO_MODE: "on",
    NODE_ENV: mode === "producción" ? "production" : mode === "desarrollo" ? "development" : "test",
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.VERCEL;
  delete env.VERCEL_ENV;
  if (mode === "pruebas") env.NODE_TEST_CONTEXT = "child-v8";
  const result = spawnSync(process.execPath, ["--import", "tsx", "-e", ATTEMPTS], {
    env,
    encoding: "utf8",
    timeout: 90_000,
  });
  const line = result.stdout.split("\n").find((l) => l.startsWith("RESULTADO "));
  assert.ok(line, result.stdout + result.stderr);
  return JSON.parse(line.slice("RESULTADO ".length)) as Record<string, unknown>;
}

const NOTHING = {
  prueba: false,
  demo: false,
  almacenamiento: false,
  cuentaDemo: "rechazado",
  cargaLocal: "rechazado",
};
const counts = async () => ({
  usuarios: await prisma.user.count(),
  sesiones: await prisma.session.count(),
});

for (const mode of ["desarrollo", "pruebas"] as const) {
  test(`a través de un túnel (${mode}) no hay funciones de desarrollo ni escrituras`, async () => {
    const before = await counts();
    const connections = await tunnel.connections();
    assert.deepEqual(attempt(tunnel.url, mode), {
      ...NOTHING,
      registro: "rechazado",
      escritura: "rechazado",
    });
    assert.deepEqual(await counts(), before);
    // Se rechaza antes de marcar: el otro lado del túnel no recibe nada.
    assert.equal(await tunnel.connections(), connections);
  });
}

test("en modo producción no hay funciones de desarrollo, ni en local", async () => {
  const result = attempt(URL_, "producción");
  for (const [key, value] of Object.entries(NOTHING)) assert.equal(result[key], value, key);
  await prisma.user.deleteMany({ where: { email: "tunel-app@test.local" } });
});
