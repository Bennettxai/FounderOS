import { spawn, execFile } from "node:child_process";
import * as pty from "node-pty";
import { buildSessionEnv } from "./env";

export function start(shell: string, args: string[], cwd: string) {
  // ruleid: fos-ts-pty-env-spread
  pty.spawn(shell, args, { cwd, env: { ...process.env, TERM: "xterm-256color" } });
  // ruleid: fos-ts-pty-env-spread
  spawn("node", ["daemon.cjs"], { detached: true, env: process.env });
  // ruleid: fos-ts-pty-env-spread
  execFile("git", ["status"], { env: Object.assign({}, process.env, { GIT_DIR: cwd }) });
  // ok: fos-ts-pty-env-spread
  pty.spawn(shell, args, { cwd, env: buildSessionEnv({ parent: process.env, shell }) });
  // ok: fos-ts-pty-env-spread
  spawn("git", ["status"], { env: { HOME: process.env.HOME ?? "", PATH: "/usr/bin:/bin" } });
}
