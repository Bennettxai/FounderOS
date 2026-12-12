// Test helpers for the daemon (FounderOS; not ported): a fake PTY and a
// server on a temporary socket. Used by the *.test.ts files beside it and by
// terminals/*.test.ts. Never used by the daemon itself.

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Pty, PtyOnData, PtyOnExit, SpawnOptions } from "./Pty";
import type { SessionMeta } from "./protocol";
import { Server, type LogEvent, type ServerOptions } from "./Server";

export class FakePty implements Pty {
  static nextPid = 90_000;
  readonly pid = FakePty.nextPid++;
  meta: SessionMeta;
  written: Buffer[] = [];
  killed: string[] = [];
  paused = false;
  private dataCbs: PtyOnData[] = [];
  private exitCbs: PtyOnExit[] = [];
  constructor(meta: SessionMeta) {
    this.meta = meta;
  }
  write(data: Buffer): void {
    this.written.push(Buffer.from(data));
  }
  resize(cols: number, rows: number): void {
    this.meta = { ...this.meta, cols, rows };
  }
  kill(signal?: NodeJS.Signals): void {
    this.killed.push(signal ?? "SIGHUP");
    queueMicrotask(() => this.exit(null, 1));
  }
  onData(cb: PtyOnData): void {
    this.dataCbs.push(cb);
  }
  onExit(cb: PtyOnExit): void {
    this.exitCbs.push(cb);
  }
  pause(): void {
    this.paused = true;
  }
  resume(): void {
    this.paused = false;
  }
  quiesce(): void {
    this.paused = true;
  }
  dispose(): void {}
  getMasterFd(): number {
    return -1;
  }
  emit(data: string | Buffer): void {
    const b = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    for (const cb of this.dataCbs) cb(b);
  }
  exit(code: number | null, signal: number | null = null): void {
    const cbs = this.exitCbs;
    this.exitCbs = [];
    for (const cb of cbs) cb({ code, signal });
  }
}

export function tempRunDir(prefix = "fos-ptyd-"): string {
  // Short paths: a Unix socket path is limited to ~104 bytes on macOS.
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

export function newToken(): Buffer {
  return crypto.randomBytes(32);
}

export async function startFakeServer(over: Partial<ServerOptions> = {}): Promise<{
  server: Server;
  socketPath: string;
  token: Buffer;
  ptys: FakePty[];
  logs: LogEvent[];
  dir: string;
}> {
  const dir = tempRunDir();
  const socketPath = path.join(dir, "pty.sock");
  const token = newToken();
  const tokenFile = path.join(dir, "pty.token");
  fs.writeFileSync(tokenFile, token.toString("hex"), { mode: 0o600 });
  const ptys: FakePty[] = [];
  const logs: LogEvent[] = [];
  const server = new Server({
    socketPath,
    daemonVersion: "2.2.0",
    token,
    tokenFile,
    log: (e) => logs.push(e),
    spawnPty: (o: SpawnOptions) => {
      const p = new FakePty(o.meta);
      ptys.push(p);
      return p;
    },
    ...over,
  });
  await server.listen();
  return { server, socketPath, token, ptys, logs, dir };
}

export const META: SessionMeta = { shell: "/bin/sh", argv: [], cwd: "/", env: {}, cols: 80, rows: 24 };

/**
 * A stand-in for the daemon bundle that runs main.ts through tsx, so tests
 * exercise the real daemon (real node-pty) without a build step. Its name
 * ends in pty-daemon.cjs, which main.ts takes as "run as the entry point".
 */
export function tsxDaemonBundle(dir: string): string {
  const desktop = path.resolve(__dirname, "../../..");
  const file = path.join(dir, "pty-daemon.cjs");
  fs.writeFileSync(
    file,
    [
      `require(${JSON.stringify(path.join(desktop, "node_modules/tsx/dist/cjs/index.cjs"))});`,
      `require(${JSON.stringify(path.join(desktop, "src/main/pty-daemon/main.ts"))});`,
      "",
    ].join("\n"),
  );
  return file;
}
