// Demuestra que una conexión ya abierta llega a una base de datos que se
// ejecuta en este equipo y está aislada, y no a otra a través de un túnel o un
// proxy en localhost. Que la URL diga "localhost" no demuestra nada.
//
// La prueba se basa en el sistema operativo y tiene dos pasos:
//   1. Antes de conectar: quien escucha en ese puerto de este equipo debe ser un
//      motor de base de datos. Un túnel o un proxy se rechazan sin que la
//      conexión llegue a salir hacia el destino.
//   2. Ya conectado: se identifica el proceso local que tiene el OTRO extremo de
//      la conexión TCP y se exige que sea el propio motor que responde:
//        - PostgreSQL: el proceso se llama "postgres" y su PID es el que informa
//          el servidor (pg_backend_pid).
//        - `prisma dev` (PGlite): es el proceso que Prisma tiene registrado para
//          ese puerto y ejecuta su servidor local.
//
// Ante cualquier duda se niega. No existe ninguna variable de entorno que lo
// desactive: las herramientas del sistema se llaman por ruta absoluta y la
// carpeta personal se obtiene del sistema, no de HOME ni PATH.
import { execFile } from "child_process";
import { existsSync, readdirSync, readFileSync } from "fs";
import { userInfo } from "os";
import { join } from "path";
import { Client, type PoolConfig } from "pg";
import { isLocalTarget, parseDatabaseTarget } from "./dbTarget";

export class LocalInstanceError extends Error {
  constructor(reason: string) {
    super(`No se puede demostrar que el destino es una base local aislada: ${reason}.`);
  }
}

type Endpoint = { address: string; port: number };
export type Connection = { local: Endpoint; remote: Endpoint };
export type ProcessRef = { pid: number; command: string };
export type ServerFacts = {
  pid: number;
  database: string;
  version: string;
  address: string | null;
  port: number | null;
  recovery: boolean;
  replicas: number;
  publications: number;
  subscriptions: number;
  foreign_servers: number;
};

// Una sola consulta, para no intercalar varias en bases de una sola sesión.
const FACTS_SQL = `
  SELECT pg_backend_pid() AS pid,
         current_database() AS database,
         version() AS version,
         host(inet_server_addr()) AS address,
         inet_server_port() AS port,
         pg_is_in_recovery() AS recovery,
         (SELECT count(*) FROM pg_stat_replication)::int AS replicas,
         (SELECT count(*) FROM pg_publication)::int AS publications,
         (SELECT count(*) FROM pg_subscription)::int AS subscriptions,
         (SELECT count(*) FROM pg_foreign_server)::int AS foreign_servers`;

const normalize = (address: string) =>
  address
    .replace(/^\[|\]$/g, "")
    .replace(/^::ffff:/i, "")
    .toLowerCase();

export function isLoopback(address: string): boolean {
  const plain = normalize(address);
  return plain === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(plain);
}

// Interpreta `lsof -F pcn`: procesos que tienen el otro extremo de la conexión.
export function findPeerProcesses(output: string, connection: Connection): ProcessRef[] {
  const found = new Map<number, ProcessRef>();
  let current: ProcessRef | undefined;
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) current = { pid: Number(value), command: "" };
    else if (line.startsWith("c") && current) current.command = value;
    else if (line.startsWith("n") && current) {
      const ends = value.match(/^(.+):(\d+)->(.+):(\d+)$/);
      if (
        ends &&
        // Visto desde el otro extremo: su origen es nuestro destino.
        normalize(ends[1]) === normalize(connection.remote.address) &&
        Number(ends[2]) === connection.remote.port &&
        normalize(ends[3]) === normalize(connection.local.address) &&
        Number(ends[4]) === connection.local.port
      ) {
        found.set(current.pid, current);
      }
    }
  }
  return [...found.values()];
}

// Direcciones en las que un proceso de este equipo recibiría la conexión.
const LISTEN_ADDRESSES: Record<string, string[]> = {
  localhost: ["127.0.0.1", "::1"],
  "127.0.0.1": ["127.0.0.1"],
  "::1": ["::1"],
  "[::1]": ["::1"],
};

// Interpreta `lsof -F pcn` de sockets en escucha: procesos que podrían recibir
// una conexión a `host:port`.
export function findListeningProcesses(output: string, host: string, port: number): ProcessRef[] {
  const addresses = LISTEN_ADDRESSES[host] ?? [];
  const found = new Map<number, ProcessRef>();
  let current: ProcessRef | undefined;
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) current = { pid: Number(value), command: "" };
    else if (line.startsWith("c") && current) current.command = value;
    else if (line.startsWith("n") && current) {
      const end = value.match(/^(.+):(\d+)$/);
      if (
        end &&
        !value.includes("->") &&
        Number(end[2]) === port &&
        (end[1] === "*" || addresses.includes(normalize(end[1])))
      ) {
        found.set(current.pid, current);
      }
    }
  }
  return [...found.values()];
}

// Todos los que escuchan deben ser un motor de base de datos: si hay otro, no se
// sabe cuál recibiría la conexión.
export function assessListeners(
  listeners: ProcessRef[],
  registeredPrismaDev: ReadonlySet<number>,
): void {
  if (listeners.length === 0) {
    throw new LocalInstanceError(
      "no se ve ningún proceso de este usuario escuchando en ese puerto (¿la base está detenida?)",
    );
  }
  const other = listeners.find(
    (p) => p.command !== "postgres" && !registeredPrismaDev.has(p.pid),
  );
  if (other) {
    throw new LocalInstanceError(
      `en ese puerto escucha el proceso "${other.command}", que no es PostgreSQL ni un servidor de \`prisma dev --detach\` registrado (¿túnel, proxy o contenedor?)`,
    );
  }
}

const isPglite = (facts: ServerFacts) => facts.version.includes("wasm32");

// La decisión, separada de la recogida de datos.
export function assessLocalInstance(input: {
  connection: Connection;
  peers: ProcessRef[];
  facts: ServerFacts;
  expectedDatabase: string;
  registeredPrismaDev: boolean;
}): void {
  const { connection, peers, facts } = input;
  const refuse = (reason: string): never => {
    throw new LocalInstanceError(reason);
  };

  if (!isLoopback(connection.remote.address)) refuse("la conexión no es a este equipo");
  if (peers.length !== 1) {
    refuse("no se identifica un único proceso local en el otro extremo de la conexión");
  }
  const [peer] = peers;
  if (facts.database !== input.expectedDatabase) {
    refuse("el servidor respondió desde otra base de datos");
  }
  if (
    facts.recovery !== false ||
    facts.replicas !== 0 ||
    facts.publications !== 0 ||
    facts.subscriptions !== 0 ||
    facts.foreign_servers !== 0
  ) {
    refuse("la instancia no está aislada (réplica, replicación o servidores externos)");
  }

  if (isPglite(facts)) {
    if (!input.registeredPrismaDev) {
      refuse(
        `el otro extremo es el proceso "${peer.command}", no un servidor de \`prisma dev --detach\` registrado (¿túnel o proxy?)`,
      );
    }
    return;
  }
  if (peer.command !== "postgres" || peer.pid !== facts.pid) {
    refuse(
      `el otro extremo es el proceso "${peer.command}", no el PostgreSQL que responde (¿túnel, proxy o contenedor?)`,
    );
  }
  if (!facts.address || !isLoopback(facts.address) || facts.port !== connection.remote.port) {
    refuse("el servidor no recibe la conexión directamente en este equipo");
  }
}

// ---------- Recogida de datos del sistema ----------

// `emptyStatus` es el código con el que la herramienta dice "no encontré nada".
function systemTool(candidates: string[], args: string[], emptyStatus?: number): Promise<string> {
  const tool = candidates.find((path) => existsSync(/* turbopackIgnore: true */ path));
  if (!tool) {
    return Promise.reject(new LocalInstanceError(`falta la herramienta ${candidates[0]}`));
  }
  return new Promise((resolve, reject) => {
    execFile(
      /* turbopackIgnore: true */ tool,
      args,
      // Entorno propio: nada del proceso actual influye en la respuesta.
      { env: { LC_ALL: "C" } as unknown as NodeJS.ProcessEnv, timeout: 20_000 },
      (error, stdout) => {
        if (!error) return resolve(String(stdout));
        if (error.code === emptyStatus && !String(stdout)) return resolve("");
        reject(new LocalInstanceError(`${tool} no pudo identificar el proceso`));
      },
    );
  });
}

// `prisma dev` anota en un archivo qué proceso atiende cada puerto.
async function isRegisteredPrismaDev(pid: number, port: number): Promise<boolean> {
  const home = userInfo().homedir;
  const roots = [
    join(/* turbopackIgnore: true */ home, "Library", "Application Support", "prisma-dev-nodejs"),
    join(/* turbopackIgnore: true */ home, ".local", "share", "prisma-dev-nodejs"),
  ];
  for (const root of roots) {
    if (!existsSync(/* turbopackIgnore: true */ root)) continue;
    for (const entry of readdirSync(/* turbopackIgnore: true */ root)) {
      let state: {
        name?: string;
        pid?: number;
        databasePort?: number;
        shadowDatabasePort?: number;
      };
      try {
        const file = join(/* turbopackIgnore: true */ root, entry, "server.json");
        state = JSON.parse(readFileSync(/* turbopackIgnore: true */ file, "utf8"));
      } catch {
        continue;
      }
      // El mismo servidor atiende la base principal y la "shadow" de migraciones.
      if (state.pid !== pid || ![state.databasePort, state.shadowDatabasePort].includes(port)) {
        continue;
      }
      const command = (
        await systemTool(["/bin/ps", "/usr/bin/ps"], ["-ww", "-o", "command=", "-p", String(pid)])
      ).trim();
      return (
        /\/@prisma\/dev\/dist\/daemon\.[cm]?js /.test(command) &&
        command.endsWith(` ${state.name}`)
      );
    }
  }
  return false;
}

const LSOF = ["/usr/sbin/lsof", "/usr/bin/lsof"];

// Antes de conectar: comprueba quién recibiría la conexión.
export async function assertLocalListener(host: string, port: number): Promise<void> {
  if (!LISTEN_ADDRESSES[host]) throw new LocalInstanceError("el host no es local");
  const listeners = findListeningProcesses(
    await systemTool(LSOF, ["-nP", "+c0", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpcn"], 1),
    host,
    port,
  );
  const registered = new Set<number>();
  for (const { pid, command } of listeners) {
    if (command !== "postgres" && (await isRegisteredPrismaDev(pid, port))) registered.add(pid);
  }
  assessListeners(listeners, registered);
}

type OpenClient = {
  query(sql: string): Promise<{ rows: unknown[] }>;
  connection?: {
    stream?: {
      localAddress?: string;
      localPort?: number;
      remoteAddress?: string;
      remotePort?: number;
    };
  };
};

// `client` es un cliente de `pg` ya conectado. Devuelve la dirección con la que
// realmente se habló, para poder fijarla en quien se conecte después.
export async function assertLocalIsolatedInstance(
  client: unknown,
  expectedDatabase: string,
): Promise<string> {
  const open = client as OpenClient;
  const stream = open.connection?.stream;
  if (
    !stream?.localAddress ||
    !stream.localPort ||
    !stream.remoteAddress ||
    !stream.remotePort
  ) {
    throw new LocalInstanceError("no es una conexión TCP que pueda inspeccionarse");
  }
  const connection: Connection = {
    local: { address: stream.localAddress, port: stream.localPort },
    remote: { address: stream.remoteAddress, port: stream.remotePort },
  };
  // Primero la dirección: no tiene sentido preguntar nada a un servidor remoto.
  if (!isLoopback(connection.remote.address)) {
    throw new LocalInstanceError("la conexión no es a este equipo");
  }
  const facts = (await open.query(FACTS_SQL)).rows[0] as ServerFacts;
  const peers = findPeerProcesses(
    await systemTool(LSOF, ["-nP", "+c0", `-iTCP:${connection.local.port}`, "-Fpcn"]),
    connection,
  );
  const registeredPrismaDev =
    isPglite(facts) &&
    peers.length === 1 &&
    (await isRegisteredPrismaDev(peers[0].pid, connection.remote.port));
  assessLocalInstance({ connection, peers, facts, expectedDatabase, registeredPrismaDev });
  return normalize(connection.remote.address);
}

type ConnectCallback = (error: Error | null) => void;

// Un cliente de `pg` que solo llega a una instancia local aislada demostrada.
// Hace las dos comprobaciones en cada conexión, antes de entregarla.
export class LocalOnlyClient extends Client {
  // La dirección con la que realmente se habló.
  verifiedAddress?: string;

  connect(): Promise<Client>;
  connect(callback: ConnectCallback): void;
  connect(callback?: ConnectCallback): Promise<Client> | void {
    const dial = () => super.connect();
    const verified = (async () => {
      await assertLocalListener(this.host, this.port);
      await dial();
      try {
        this.verifiedAddress = await assertLocalIsolatedInstance(this, this.database ?? "");
      } catch (e) {
        await this.end().catch(() => {});
        throw e;
      }
      return this;
    })();
    if (!callback) return verified;
    verified.then(() => callback(null), callback);
  }
}

// Opciones para un pool de `pg` cuyas conexiones se verifican todas.
export function localOnlyPoolConfig(url: string | undefined): PoolConfig {
  const target = parseDatabaseTarget(url);
  if (!isLocalTarget(target)) throw new LocalInstanceError("el host no es local");
  return { connectionString: url, Client: LocalOnlyClient };
}
