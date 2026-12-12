import { quote } from "./quote";

interface Engine {
  input(id: string, data: string): void;
}

export function launch(engine: Engine, id: string, bin: string, args: string[], prompt: string, preset: { command: string }) {
  // ruleid: fos-ts-pty-typed-command
  engine.input(id, `${bin} ${args.map(quote).join(" ")}\r`);
  // ruleid: fos-ts-pty-typed-command
  engine.input(id, preset.command + " " + quote(prompt) + "\n");
  // ruleid: fos-ts-pty-typed-command
  const plan = { typeWhenReady: `${preset.command} ${quote(prompt)}\r` };
  // ok: fos-ts-pty-typed-command
  engine.input(id, prompt);
  // ok: fos-ts-pty-typed-command
  const stdinPlan = { typeAfterQuiet: `${prompt}\r` };
  return [plan, stdinPlan];
}
