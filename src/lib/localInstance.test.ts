// Solo se escribe en una base que se demuestra local y aislada. Incluye un
// túnel real (un reenviador TCP en otro proceso) hacia la base de pruebas.
import "dotenv/config";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { prisma } from "./db";
import { parseDatabaseTarget } from "./dbTarget";
import {
  assertLocalIsolatedInstance,
  assessListeners,
  assessLocalInstance,
  findListeningProcesses,
  findPeerProcesses,
  isLoopback,
  LocalInstanceError,
  LocalOnlyClient,
  localOnlyPoolConfig,
  type Connection,
  type ServerFacts,
} from "./localInstance";
import { openLocalWriteDatabase, readOnly } from "./scriptDatabase";
import { requireLocalDatabase, singleSessionDatabase } from "./testHelpers";
import { openTunnel } from "./testTunnel";

const URL_ = process.env.DATABASE_URL!;
const DATABASE = parseDatabaseTarget(URL_).database;
const RUN = Date.now().toString(36);
let tunnel: Awaited<ReturnType<typeof openTunnel>>;

before(async () => {
  await requireLocalDatabase();
  tunnel = await openTunnel(URL_);
});
after(async () => {
  tunnel?.close();
  await prisma.user.deleteMany({ where: { email: { startsWith: `tunel-${RUN}` } } });
  await prisma.$disconnect();
});

// ---------- La decisión ----------

const connection: Connection = {
  local: { address: "127.0.0.1", port: 50000 },
  remote: { address: "127.0.0.1", port: 5432 },
};
const postgresFacts: ServerFacts = {
  pid: 900,
  database: "db",
  version: "PostgreSQL 17.0 on aarch64-apple-darwin",
  address: "127.0.0.1",
  port: 5432,
  recovery: false,
  replicas: 0,
  publications: 0,
  subscriptions: 0,
  foreign_servers: 0,
};
const pgliteFacts: ServerFacts = {
  ...postgresFacts,
  pid: 42,
  version: "PostgreSQL 17.5 on wasm32-unknown-linux-gnu",
  address: null,
  port: null,
};
const assess = (over: Partial<Parameters<typeof assessLocalInstance>[0]> = {}) =>
  assessLocalInstance({
    connection,
    peers: [{ pid: 900, command: "postgres" }],
    facts: postgresFacts,
    expectedDatabase: "db",
    registeredPrismaDev: false,
    ...over,
  });

test("acepta un PostgreSQL local directo y un `prisma dev` registrado", () => {
  assert.doesNotThrow(() => assess());
  assert.doesNotThrow(() =>
    assess({
      facts: pgliteFacts,
      peers: [{ pid: 7, command: "node" }],
      registeredPrismaDev: true,
    }),
  );
});

test("rechaza túneles, proxies y contenedores aunque el servidor parezca correcto", () => {
  for (const command of ["ssh", "kubectl", "cloud-sql-proxy", "socat", "node", "com.docker.backend", "pgbouncer"]) {
    // El proceso del extremo no es el motor, aunque el PID coincidiera.
    assert.throws(() => assess({ peers: [{ pid: 900, command }] }), LocalInstanceError, command);
  }
  // Se llama postgres pero no es quien responde.
  assert.throws(() => assess({ peers: [{ pid: 901, command: "postgres" }] }), LocalInstanceError);
  // Un PostgreSQL remoto que dice ser local desde su propio punto de vista.
  assert.throws(() => assess({ peers: [{ pid: 12, command: "ssh" }], facts: postgresFacts }));
  // PGlite sin proceso registrado por Prisma.
  assert.throws(
    () => assess({ facts: pgliteFacts, peers: [{ pid: 7, command: "node" }] }),
    /prisma dev/,
  );
});

test("rechaza ante cualquier dato que falte o no cuadre", () => {
  const cases: Partial<Parameters<typeof assessLocalInstance>[0]>[] = [
    { peers: [] },
    { peers: [{ pid: 900, command: "postgres" }, { pid: 901, command: "postgres" }] },
    { connection: { ...connection, remote: { address: "10.0.0.5", port: 5432 } } },
    { expectedDatabase: "otra" },
    { facts: { ...postgresFacts, address: null } },
    { facts: { ...postgresFacts, address: "10.1.2.3" } },
    { facts: { ...postgresFacts, port: 6000 } },
  ];
  for (const over of cases) {
    assert.throws(() => assess(over), LocalInstanceError, JSON.stringify(over));
  }
});

test("rechaza una instancia no aislada, también si es `prisma dev`", () => {
  for (const change of [
    { recovery: true },
    { replicas: 1 },
    { publications: 1 },
    { subscriptions: 1 },
    { foreign_servers: 1 },
  ]) {
    assert.throws(() => assess({ facts: { ...postgresFacts, ...change } }), /aislada/);
    assert.throws(
      () => assess({ facts: { ...pgliteFacts, ...change }, registeredPrismaDev: true }),
      /aislada/,
    );
  }
});

test("solo las direcciones de este equipo son locales", () => {
  for (const a of ["127.0.0.1", "127.8.8.8", "::1", "[::1]", "::ffff:127.0.0.1"]) {
    assert.equal(isLoopback(a), true, a);
  }
  for (const a of ["0.0.0.0", "10.0.0.1", "192.168.1.5", "::", "fe80::1", "localhost", "::ffff:10.0.0.1"]) {
    assert.equal(isLoopback(a), false, a);
  }
});

test("identifica solo el proceso del otro extremo de esta conexión", () => {
  const output = [
    "p10", "cnode", "f12", "n127.0.0.1:50000->127.0.0.1:5432",
    "p900", "cpostgres", "f8", "n127.0.0.1:5432->127.0.0.1:50000",
    "p901", "cpostgres", "f8", "n127.0.0.1:5432->127.0.0.1:50001",
    "p902", "cssh", "f8", "n[::1]:5432->[::1]:50000",
    "p903", "cpostgres", "f3", "n127.0.0.1:5432",
  ].join("\n");
  assert.deepEqual(findPeerProcesses(output, connection), [{ pid: 900, command: "postgres" }]);
  assert.deepEqual(
    findPeerProcesses(output, {
      local: { address: "::1", port: 50000 },
      remote: { address: "::1", port: 5432 },
    }),
    [{ pid: 902, command: "ssh" }],
  );
  assert.deepEqual(findPeerProcesses("", connection), []);
});

test("identifica quién recibiría una conexión antes de marcar", () => {
  const output = [
    "p900", "cpostgres", "f7", "n127.0.0.1:5432", "f8", "n[::1]:5432",
    "p35", "cssh", "f4", "n[::1]:5432",
    "p36", "cnode", "f4", "n*:6000",
    "p37", "cnode", "f4", "n192.168.1.5:5432",
    "p38", "cnode", "f4", "n127.0.0.1:50000->127.0.0.1:5432",
  ].join("\n");
  const names = (host: string, port = 5432) =>
    findListeningProcesses(output, host, port).map((p) => p.command);
  assert.deepEqual(names("127.0.0.1"), ["postgres"]);
  assert.deepEqual(names("::1"), ["postgres", "ssh"]);
  assert.deepEqual(names("localhost"), ["postgres", "ssh"]);
  assert.deepEqual(names("localhost", 6000), ["node"]);
  assert.deepEqual(names("127.0.0.1", 7000), []);
  assert.deepEqual(names("db.example.com"), []);
});

test("solo se marca si todo lo que escucha es un motor de base de datos", () => {
  const postgres = { pid: 900, command: "postgres" };
  const node = { pid: 7, command: "node" };
  assert.doesNotThrow(() => assessListeners([postgres], new Set()));
  assert.doesNotThrow(() => assessListeners([node], new Set([7])));
  assert.throws(() => assessListeners([], new Set()), /ningún proceso/);
  assert.throws(() => assessListeners([node], new Set()), /proceso "node"/);
  assert.throws(() => assessListeners([node], new Set([8])), LocalInstanceError);
  for (const command of ["ssh", "kubectl", "socat", "com.docker.backend", "pgbouncer"]) {
    assert.throws(() => assessListeners([postgres, { pid: 1, command }], new Set()), LocalInstanceError);
  }
});

// ---------- Contra la base de pruebas ----------

async function verify(url: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await assertLocalIsolatedInstance(client, DATABASE);
  } finally {
    await client.end();
  }
}

test("la conexión directa a la base de pruebas supera la comprobación", async () => {
  await verify(URL_);
});

// Segunda comprobación, con un cliente corriente que ya se conectó.
test("la misma base a través de un túnel en localhost se rechaza", async () => {
  await assert.rejects(verify(tunnel.url), /el otro extremo es el proceso "node"/);
});

async function connectLocalOnly(url: string) {
  const client = new LocalOnlyClient({ connectionString: url });
  await client.connect();
  await client.end();
  return client;
}

test("el túnel se rechaza antes de recibir ninguna conexión", async () => {
  const before = await tunnel.connections();
  await assert.rejects(connectLocalOnly(tunnel.url), /en ese puerto escucha el proceso "node"/);
  const asLocalhost = new URL(tunnel.url);
  asLocalhost.hostname = "localhost";
  await assert.rejects(connectLocalOnly(asLocalhost.toString()), LocalInstanceError);
  assert.equal(await tunnel.connections(), before);
  // El contador funciona: una conexión sin la comprobación sí llega.
  await assert.rejects(verify(tunnel.url), LocalInstanceError);
  assert.equal(await tunnel.connections(), before + 1);
});

test("el cliente verificado se conecta en directo y recuerda la dirección", async () => {
  const client = await connectLocalOnly(URL_);
  assert.match(client.verifiedAddress!, /^(127\.0\.0\.1|::1)$/);
});

// Aquí quien escucha es el PostgreSQL correcto: solo la comprobación posterior a
// la conexión puede rechazarlo. Se usa una base desechable para no alterar la de
// pruebas.
test("el cliente verificado rechaza una base que no está aislada", async (t) => {
  if (await singleSessionDatabase(prisma)) return t.skip("requiere un PostgreSQL real");
  const name = `prueba_aislada_${RUN}`;
  const url = new URL(URL_);
  url.pathname = `/${name}`;
  await prisma.$executeRawUnsafe(`CREATE DATABASE ${name}`);
  try {
    await connectLocalOnly(url.toString());
    const setup = new Client({ connectionString: url.toString() });
    await setup.connect();
    await setup.query("CREATE FOREIGN DATA WRAPPER ficticio; CREATE SERVER externo FOREIGN DATA WRAPPER ficticio");
    await setup.end();
    await assert.rejects(connectLocalOnly(url.toString()), /no está aislada/);
  } finally {
    await prisma.$executeRawUnsafe(`DROP DATABASE ${name} WITH (FORCE)`);
  }
});

test("el cliente verificado no marca a un host que no es local", async () => {
  await assert.rejects(
    connectLocalOnly("postgres://u:p@base-remota.invalid:5432/db"),
    /el host no es local/,
  );
});

test("un túnel dentro del propio proceso también se rechaza", async () => {
  const target = parseDatabaseTarget(URL_);
  const server = createServer((incoming) => {
    const outgoing = connect(target.port, "127.0.0.1");
    incoming.pipe(outgoing).pipe(incoming);
    incoming.on("error", () => outgoing.destroy());
    outgoing.on("error", () => incoming.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = new URL(URL_);
  url.hostname = "127.0.0.1";
  url.port = String((server.address() as AddressInfo).port);
  try {
    await assert.rejects(verify(url.toString()), LocalInstanceError);
  } finally {
    server.close();
  }
});

test("los scripts no pueden abrir para escribir a través de un túnel ni en remoto", async () => {
  const connections = await tunnel.connections();
  await assert.rejects(openLocalWriteDatabase(tunnel.url), LocalInstanceError);
  assert.equal(await tunnel.connections(), connections);
  await assert.rejects(
    openLocalWriteDatabase("postgres://u:p@base-remota.invalid/db?sslmode=require"),
    /host no es local/,
  );
  assert.throws(() => localOnlyPoolConfig("postgres://u:p@localhost/db?host=x.invalid"));
  const direct = await openLocalWriteDatabase(URL_);
  await direct.$disconnect();
});

test("al solo mirar no se puede escribir, y la base no queda bloqueada", async () => {
  const data = (n: string) => ({
    email: `tunel-${RUN}-${n}@test.local`,
    passwordHash: "x",
    name: "x",
    role: "BUYER" as const,
  });
  for (const [i, url] of [URL_, tunnel.url].entries()) {
    const before = await prisma.user.count();
    await assert.rejects(
      readOnly(url, (tx) => tx.user.create({ data: data(`ro-${i}`) })),
      /read-only/,
    );
    assert.equal(await prisma.user.count(), before);
    assert.equal(await readOnly(url, (tx) => tx.user.count()), before);
    // Importa sobre todo en `prisma dev`, que tiene una sola sesión.
    const after = await prisma.user.create({ data: data(`despues-${i}`) });
    await prisma.user.delete({ where: { id: after.id } });
  }
});

// El cliente real de la aplicación, cargado en un proceso de pruebas aparte.
function writeFromTestProcess(url: string, extra: Record<string, string> = {}) {
  const code = `
    (async () => {
      const m = await import("./src/lib/db.ts");
      const prisma = m.prisma ?? m.default.prisma;
      try {
        await prisma.user.create({ data: { email: "tunel-${RUN}-" + Date.now() + "@test.local",
          passwordHash: "x", name: "x", role: "BUYER" } });
        console.log("ESCRITO");
      } catch (e) { console.log("RECHAZADO " + e.message); }
      await prisma.$disconnect();
    })();`;
  const env = { ...process.env, DATABASE_URL: url, NODE_TEST_CONTEXT: "child-v8", ...extra };
  const result = spawnSync(process.execPath, ["--import", "tsx", "-e", code], {
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  return result.stdout + result.stderr;
}

const written = () => prisma.user.count({ where: { email: { startsWith: `tunel-${RUN}-` } } });

test("las pruebas escriben en directo pero nunca a través de un túnel", async () => {
  assert.match(writeFromTestProcess(URL_), /ESCRITO/);
  const count = await written();
  const connections = await tunnel.connections();
  const out = writeFromTestProcess(tunnel.url);
  assert.match(out, /RECHAZADO[\s\S]*No se puede demostrar/);
  assert.equal(await written(), count);
  assert.equal(await tunnel.connections(), connections);
});

test("ninguna variable de entorno desactiva la comprobación", async () => {
  const fake = mkdtempSync(join(tmpdir(), "falso-"));
  try {
    // Herramientas falsas al frente del PATH: dejan marca si alguien las usa.
    const marker = join(fake, "usadas");
    for (const tool of ["lsof", "ps"]) {
      writeFileSync(join(fake, tool), `#!/bin/sh\necho ${tool} >> "${marker}"\n`);
      chmodSync(join(fake, tool), 0o755);
    }
    // Registro de `prisma dev` falsificado en una carpeta personal falsa.
    for (const base of [["Library", "Application Support"], [".local", "share"]]) {
      const dir = join(fake, ...base, "prisma-dev-nodejs", "falsa");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "server.json"),
        JSON.stringify({ name: "falsa", pid: tunnel.pid, databasePort: tunnel.port }),
      );
    }
    const count = await written();
    const connections = await tunnel.connections();
    const out = writeFromTestProcess(tunnel.url, {
      PATH: `${fake}:${process.env.PATH}`,
      HOME: fake,
      XDG_DATA_HOME: join(fake, ".local", "share"),
      NODE_ENV: "development",
      DEMO_MODE: "on",
      ALLOW_REMOTE_DATABASE: "1",
      SKIP_LOCAL_CHECK: "1",
      LOCAL_DATABASE: "true",
      CI: "true",
      PGHOST: "localhost",
      PGPORT: "5432",
    });
    assert.match(out, /RECHAZADO[\s\S]*No se puede demostrar/);
    assert.equal(await written(), count);
    assert.equal(await tunnel.connections(), connections);
    assert.equal(existsSync(marker), false, "no debe ejecutar herramientas del PATH");
  } finally {
    rmSync(fake, { recursive: true, force: true });
  }
});

// Impide que alguien abra la base por otra vía que no pase por la comprobación.
test("solo hay dos sitios que crean un cliente de base de datos", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (path === join("src", "generated")) return [];
      return e.isDirectory() ? files(path) : path.endsWith(".ts") || path.endsWith(".tsx") ? [path] : [];
    });
  const creators = [...files("src"), ...files("prisma")]
    .filter((f) => !f.endsWith(join("lib", "localInstance.test.ts")))
    .filter((f) => /new Prisma(Client|Pg)\(/.test(readFileSync(f, "utf8")))
    .sort();
  assert.deepEqual(creators, [join("src", "lib", "db.ts"), join("src", "lib", "scriptDatabase.ts")]);
  // Los tres scripts escriben solo a través de la apertura verificada.
  for (const script of ["seed.ts", "create-first-admin.ts", "secure-demo-accounts.ts"]) {
    const source = readFileSync(join("prisma", script), "utf8");
    assert.match(source, /openLocalWriteDatabase/, script);
    assert.doesNotMatch(source, /@prisma\/adapter-pg|from "pg"/, script);
  }
});
