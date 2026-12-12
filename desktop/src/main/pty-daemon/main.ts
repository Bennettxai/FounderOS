// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/main.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: --token-file (read once, 0600, owned by us; the token
// never enters any env), --idle-ms (the idle exit), the version comes from
// protocol/version.ts, the log is JSON lines of types, ids and codes only.
//
// The PTY daemon's entry point. Runs on the pinned Node 22 runtime staged
// with the app (CR51), never as ELECTRON_RUN_AS_NODE.
//
//   pty-daemon --socket=PATH --token-file=PATH [--buffer-bytes=N] [--idle-ms=N]
//   pty-daemon --handoff --snapshot=PATH --socket=PATH --token-file=PATH ...
//     (the PTY master fds arrive in stdio; the control channel is 'ipc')
//
// The mode signal is on argv, not env: bundlers inline process.env reads.
// Logs go to stderr (the supervisor points it at pty-daemon.log, 0600).

import * as fs from "node:fs";
import { drainPendingKills } from "./Pty";
import { PTY_DAEMON_VERSION, type HandoffMessage } from "./protocol";
import { DEFAULT_IDLE_MS, Server, TOKEN_BYTES, type LogEvent } from "./Server";
import { clearSnapshot, readSnapshot } from "./SessionStore";

interface CliArgs {
  socket: string;
  tokenFile: string;
  bufferBytes?: number;
  idleMs: number;
  snapshot?: string;
  handoff: boolean;
}

function positiveInt(raw: string, name: string): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

export function parseArgs(argv: string[]): CliArgs {
  const out: Partial<CliArgs> = { handoff: false, idleMs: DEFAULT_IDLE_MS };
  for (const arg of argv) {
    if (arg === "--handoff") out.handoff = true;
    else if (arg.startsWith("--socket=")) out.socket = arg.slice(9);
    else if (arg.startsWith("--token-file=")) out.tokenFile = arg.slice(13);
    else if (arg.startsWith("--snapshot=")) out.snapshot = arg.slice(11);
    else if (arg.startsWith("--buffer-bytes=")) out.bufferBytes = positiveInt(arg.slice(15), "--buffer-bytes");
    else if (arg.startsWith("--idle-ms=")) out.idleMs = positiveInt(arg.slice(10), "--idle-ms");
  }
  if (!out.socket) throw new Error("--socket=PATH is required");
  if (!out.tokenFile) throw new Error("--token-file=PATH is required");
  if (out.handoff && !out.snapshot) throw new Error("--snapshot=PATH is required with --handoff");
  return out as CliArgs;
}

/** Reads the token: a regular 0600 file we own, holding 64 hex characters. */
export function readTokenFile(file: string): Buffer {
  const st = fs.lstatSync(file);
  if (!st.isFile()) throw new Error("the token file is not a regular file");
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new Error("the token file belongs to another user");
  if ((st.mode & 0o077) !== 0) throw new Error("the token file is readable by others");
  const hex = fs.readFileSync(file, "utf8").trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("the token file does not hold a token");
  const token = Buffer.from(hex, "hex");
  if (token.length !== TOKEN_BYTES) throw new Error("the token file does not hold a token");
  return token;
}

function log(e: LogEvent): void {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...e })}\n`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const token = readTokenFile(args.tokenFile);
  const exitNow = async (server: Server) => {
    await server.close();
    await drainPendingKills(2000);
    process.exit(0);
  };
  let server: Server;
  const make = () =>
    new Server({
      socketPath: args.socket,
      daemonVersion: PTY_DAEMON_VERSION,
      token,
      tokenFile: args.tokenFile,
      bufferCap: args.bufferBytes,
      idleMs: args.idleMs,
      log,
      onIdle: () => void exitNow(server),
    });

  if (!args.handoff) {
    server = make();
    await server.listen();
    wireShutdown(server);
    server.armIdle();
    log({ t: "started", code: PTY_DAEMON_VERSION });
    return;
  }

  // Handoff successor: adopt the predecessor's sessions, ack, wait for it to
  // exit, then bind the socket.
  if (typeof process.send !== "function") throw new Error("the handoff receiver needs an IPC channel");
  let snapshot: ReturnType<typeof readSnapshot>;
  try {
    snapshot = readSnapshot(args.snapshot!);
  } catch (err) {
    const nak: HandoffMessage = { type: "upgrade-nak", reason: `snapshot read failed: ${(err as Error).message}` };
    process.send(nak);
    setTimeout(() => process.exit(1), 50).unref();
    return;
  }
  server = make();
  try {
    server.adoptSnapshot(snapshot);
  } catch (err) {
    const nak: HandoffMessage = { type: "upgrade-nak", reason: `adopt failed: ${(err as Error).message}` };
    process.send(nak);
    setTimeout(() => process.exit(1), 50).unref();
    return;
  }
  const ack: HandoffMessage = { type: "upgrade-ack", successorPid: process.pid };
  process.send(ack);
  await new Promise<void>((resolve) => {
    if (process.connected !== true) return resolve();
    process.once("disconnect", () => resolve());
    setTimeout(() => resolve(), 1_000).unref();
  });
  await server.listenWithRetry();
  wireShutdown(server);
  log({ t: "started-handoff", code: PTY_DAEMON_VERSION, n: snapshot.sessions.length });
  clearSnapshot(args.snapshot!);
}

function wireShutdown(server: Server): void {
  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log({ t: "signal", code: signal });
    try {
      await server.close();
      await drainPendingKills(2000);
    } catch {
      log({ t: "shutdown-error" });
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  // The supervisor's process group may get a SIGHUP when the app quits; the
  // daemon is detached and outlives it on purpose (T §3.1).
  process.on("SIGHUP", () => log({ t: "signal-ignored", code: "SIGHUP" }));
}

// Run only as the entry point (the tests import parseArgs and readTokenFile).
const entry = process.argv[1] ?? "";
if (/pty-daemon(\.c?js)?$/.test(entry) || /pty-daemon[/\\]main\.ts$/.test(entry)) {
  main().catch((err) => {
    log({ t: "fatal", code: (err as Error).message.slice(0, 200) });
    process.exit(1);
  });
}
