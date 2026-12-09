// Dónde está la clave privada de despliegue: en la carpeta personal, salvo que
// se indique otra ruta con --key=.
import { userInfo } from "os";
import { join, resolve } from "path";

export function keyPathFrom(args: string[]): { path: string; rest: string[] } {
  const option = args.find((a) => a.startsWith("--key="));
  return {
    path: resolve(
      option
        ? option.slice("--key=".length)
        : join(userInfo().homedir, ".propiedad-conecta", "deploy-key.pem"),
    ),
    rest: args.filter((a) => a !== option),
  };
}
