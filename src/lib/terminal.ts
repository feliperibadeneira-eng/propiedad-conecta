// Preguntas en una terminal interactiva, para los scripts de despliegue.
import { createInterface } from "readline";
import { Writable } from "stream";
import { PrismaGuardError } from "./prismaPolicy";

export function assertInteractive(): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new PrismaGuardError("Este paso necesita una terminal interactiva.");
  }
}

// Con `hidden`, lo que se teclea no se muestra.
export function ask(question: string, { hidden = false } = {}): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (!muted) process.stdout.write(chunk);
      callback();
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve, reject) => {
    let answered = false;
    terminal.question(question, (answer) => {
      answered = true;
      terminal.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    });
    terminal.once("close", () => {
      if (!answered) reject(new PrismaGuardError("Se canceló."));
    });
    muted = hidden;
  });
}
