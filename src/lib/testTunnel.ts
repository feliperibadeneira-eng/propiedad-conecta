// Un reenviador TCP en un proceso aparte: se comporta como un túnel (ssh -L,
// port-forward, proxy) que escucha en localhost y lleva a otra base. Cuenta las
// conexiones que recibe, para comprobar que un rechazo ocurre antes de marcar.
import { spawn } from "node:child_process";
import { parseDatabaseTarget } from "./dbTarget";

const FORWARDER = `
  const net = require("net");
  const [host, port] = process.argv.slice(1);
  let connections = 0;
  const server = net.createServer((incoming) => {
    connections++;
    const outgoing = net.connect(Number(port), host);
    incoming.pipe(outgoing).pipe(incoming);
    incoming.on("error", () => outgoing.destroy());
    outgoing.on("error", () => incoming.destroy());
  });
  server.listen(0, "127.0.0.1", () => console.log(server.address().port));
  process.stdin.on("data", () => console.log(connections));
`;

export async function openTunnel(url: string) {
  const target = parseDatabaseTarget(url);
  const host = target.host === "localhost" ? "127.0.0.1" : target.host.replace(/^\[|\]$/g, "");
  const child = spawn(process.execPath, ["-e", FORWARDER, host, String(target.port)], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { PATH: process.env.PATH } as unknown as NodeJS.ProcessEnv,
  });
  const answer = () =>
    new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.stdout.once("data", (data) => resolve(Number(String(data).trim())));
    });
  const port = await answer();
  const through = new URL(url);
  through.hostname = "127.0.0.1";
  through.port = String(port);
  return {
    url: through.toString(),
    port,
    pid: child.pid!,
    // Conexiones recibidas desde que se abrió.
    connections: async () => {
      // Margen para que el reenviador atienda lo que ya le haya llegado.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const next = answer();
      child.stdin.write("?\n");
      return next;
    },
    close: () => void child.kill(),
  };
}
