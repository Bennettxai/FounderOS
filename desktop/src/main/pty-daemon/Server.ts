// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/Server/Server.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: the hello must carry the 32-byte token (constant-time
// compare; a wrong or missing token closes the connection with no reply,
// T-03, S §6 H10); a protocol mismatch answers error and leaves the
// connection open for prepare-upgrade only (T §3.1); the limits (T-09); the
// idle exit (10 minutes with no live session, T-08); output carries seq and
// subscribe replays the screen (T-02); the handoff snapshot lives in the
// 0700 run folder and the successor gets the token file, not the token; the
// log records message types, session ids and codes only, never bytes;
// trustd probing and colour answering are not ported.

import * as childProcess from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import {
  handleClose,
  handleInput,
  handleList,
  handleOpen,
  handleResize,
  handleSubscribe,
  handleUnsubscribe,
  type Conn,
  type HandlerCtx,
} from "./handlers";
import { adoptFromFd } from "./Pty";
import {
  encodeFrame,
  FrameDecoder,
  SUPPORTED_PROTOCOL_VERSIONS,
  type ClientMessage,
  type HandoffMessage,
  type HelloMessage,
  type ServerMessage,
} from "./protocol";
import { SessionStore, serializeSessions, writeSnapshot, type HandoffSnapshot, type Session } from "./SessionStore";

/** One line of the daemon's log: what happened, never what was typed or printed. */
export interface LogEvent {
  t: string;
  id?: string;
  code?: string | number | null;
  n?: number;
}
export type DaemonLog = (e: LogEvent) => void;

export const TOKEN_BYTES = 32;
export const DEFAULT_IDLE_MS = 10 * 60 * 1000;
/** How long an ended session's last screen stays for a late subscriber. */
export const EXIT_GRACE_MS = 5_000;

export interface ServerOptions {
  socketPath: string;
  daemonVersion: string;
  /** The 32-byte token every hello must carry. */
  token: Buffer;
  /** Where the token file lives; the successor reads it from there. */
  tokenFile: string;
  bufferCap?: number;
  outboundBufferCap?: number;
  outboundPauseThreshold?: number;
  pausedConnTimeoutMs?: number;
  /** Exit after this long with no live session (default 10 minutes). */
  idleMs?: number;
  /** Called when the idle timer fires; main.ts closes and exits. */
  onIdle?: () => void;
  log?: DaemonLog;
  /** Tests inject a fake PTY spawner. */
  spawnPty?: HandlerCtx["spawnPty"];
  /** Tests inject timers (node:test mock timers). */
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void };
  clearTimer?: (t: unknown) => void;
}

const DEFAULT_OUTBOUND_BUFFER_CAP_BYTES = 8 * 1024 * 1024;
// Flow control: past this much buffered for one subscriber, pause the
// producing PTYs; resume on 'drain' (as VS Code's ptyHost does).
const DEFAULT_OUTBOUND_PAUSE_THRESHOLD_BYTES = 1 * 1024 * 1024;
// A subscriber still congested after this long is dropped, so one wedged
// reader can't freeze every terminal.
const DEFAULT_PAUSED_CONN_TIMEOUT_MS = 30_000;

interface ConnState extends Conn {
  socket: net.Socket;
  decoder: FrameDecoder;
  /** null before a valid hello. */
  negotiated: number | null;
  /** A valid token but no common protocol: only prepare-upgrade is allowed. */
  upgradeOnly: boolean;
  pausedSessions: Set<string>;
  pauseTimer: NodeJS.Timeout | null;
}

/** Constant-time token check; any shape problem is a plain false. */
export function tokenMatches(expected: Buffer, presented: unknown): boolean {
  if (typeof presented !== "string" || !/^[0-9a-f]{64}$/i.test(presented)) return false;
  const got = Buffer.from(presented, "hex");
  if (got.length !== expected.length || expected.length !== TOKEN_BYTES) return false;
  return crypto.timingSafeEqual(got, expected);
}

/**
 * The idle exit (T-08): armed whenever no session is live, cleared by the
 * next open. Exported for supervisor.test.ts's fake-clock case.
 */
export class IdleTimer {
  private timer: unknown = null;
  constructor(
    private readonly ms: number,
    private readonly fire: () => void,
    private readonly setTimer: NonNullable<ServerOptions["setTimer"]> = (fn, ms) => setTimeout(fn, ms),
    private readonly clearTimer: NonNullable<ServerOptions["clearTimer"]> = (t) => clearTimeout(t as NodeJS.Timeout),
  ) {}
  /** Call on every change in the live count. */
  update(liveSessions: number): void {
    if (liveSessions > 0) {
      this.stop();
      return;
    }
    if (this.timer !== null) return;
    const t = this.setTimer(() => {
      this.timer = null;
      this.fire();
    }, this.ms);
    t.unref?.();
    this.timer = t;
  }
  stop(): void {
    if (this.timer === null) return;
    this.clearTimer(this.timer);
    this.timer = null;
  }
  get armed(): boolean {
    return this.timer !== null;
  }
}

export class Server {
  private readonly server: net.Server;
  private readonly store: SessionStore;
  private readonly conns = new Set<ConnState>();
  private readonly opts: ServerOptions;
  private readonly idle: IdleTimer;
  private readonly log: DaemonLog;

  constructor(opts: ServerOptions) {
    if (opts.token.length !== TOKEN_BYTES) throw new Error(`the daemon token must be ${TOKEN_BYTES} bytes`);
    this.opts = opts;
    this.log = opts.log ?? (() => {});
    this.store = new SessionStore({ bufferCap: opts.bufferCap });
    this.server = net.createServer((socket) => this.onConnection(socket));
    this.idle = new IdleTimer(opts.idleMs ?? DEFAULT_IDLE_MS, () => {
      this.log({ t: "idle-exit" });
      opts.onIdle?.();
    }, opts.setTimer, opts.clearTimer);
  }

  /** Live sessions (tests). */
  get liveSessions(): number {
    return this.store.liveCount();
  }

  /** Start the idle clock (a fresh daemon has no sessions yet). */
  armIdle(): void {
    this.idle.update(this.store.liveCount());
  }

  async listen(): Promise<void> {
    // The supervisor made the run folder 0700 and checked it; the daemon
    // only replaces its own socket path.
    try {
      fs.unlinkSync(this.opts.socketPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    const oldMask = process.umask(0o177);
    try {
      await new Promise<void>((resolve, reject) => {
        this.server.once("error", reject);
        this.server.listen(this.opts.socketPath, () => {
          this.server.off("error", reject);
          resolve();
        });
      });
    } finally {
      process.umask(oldMask);
    }
    // Owner only. The socket's mode and the token together are the boundary.
    fs.chmodSync(this.opts.socketPath, 0o600);
    this.log({ t: "listening" });
  }

  /** Handoff: the predecessor's close can race our bind; retry on EADDRINUSE. */
  async listenWithRetry(timeoutMs = 5_000): Promise<void> {
    const start = Date.now();
    let lastErr: unknown = null;
    while (Date.now() - start < timeoutMs) {
      try {
        await this.listen();
        return;
      } catch (err) {
        lastErr = err;
        if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    throw lastErr ?? new Error("listenWithRetry timed out");
  }

  /**
   * Handoff receiver: rebuild the store from the predecessor's snapshot.
   * Each PTY master fd is taken from the inherited stdio at its fdIndex.
   */
  adoptSnapshot(snapshot: HandoffSnapshot): void {
    const adopted: Session[] = [];
    try {
      for (const s of snapshot.sessions) {
        const pty = adoptFromFd({ fd: s.fdIndex, pid: s.pid, meta: s.meta });
        let session: Session | null = null;
        try {
          session = this.store.add(s.id, pty, { seq: s.seq, screen: s.screen, ring: s.ring });
          this.wireSession(session);
          adopted.push(session);
        } catch (err) {
          if (session) this.store.delete(session.id);
          try {
            pty.dispose({ keepExitPolling: false });
          } catch {
            // Preserve the adoption error.
          }
          throw err;
        }
      }
    } catch (err) {
      // The predecessor keeps ownership and keeps serving. Close only this
      // successor's inherited copies; never signal the shared shells.
      for (const session of adopted) {
        try {
          session.pty.dispose({ keepExitPolling: false });
        } catch {
          // Best effort.
        }
        this.store.delete(session.id);
      }
      throw err;
    }
    this.log({ t: "adopted", n: adopted.length });
    this.idle.update(this.store.liveCount());
  }

  /**
   * Handoff sender: start a successor from the bundle now on disk, hand it
   * every live PTY master fd, wait for its ack, then exit.
   */
  async prepareUpgrade(): Promise<{ ok: true; successorPid: number } | { ok: false; reason: string }> {
    const liveSessions = [...this.store.all()].filter((s) => !s.exited);
    const fdIndexBySessionId = new Map<string, number>();
    // Successor stdio: [0] ignore, [1] [2] inherit (the log), [3] ipc,
    // [4..] one PTY master fd per live session.
    const HANDOFF_STDIO_PTY_BASE = 4;
    const stdio: Array<"ignore" | "inherit" | "ipc" | number> = ["ignore", "inherit", "inherit", "ipc"];
    // Stop reading every PTY first (FounderOS): output from here on waits in
    // the kernel's PTY buffer for the successor, so nothing read after the
    // snapshot is lost, and each screen covers exactly the seq it carries.
    for (const session of liveSessions) session.pty.quiesce();
    const resumeAll = () => {
      for (const session of liveSessions) if (!session.exited) session.pty.resume();
    };
    const screens = new Map<string, string>();
    for (const [i, session] of liveSessions.entries()) {
      fdIndexBySessionId.set(session.id, HANDOFF_STDIO_PTY_BASE + i);
      stdio.push(session.pty.getMasterFd());
      screens.set(session.id, (await this.store.screenSnapshot(session)).screen);
    }
    const snapshotPath = path.join(path.dirname(this.opts.socketPath), `handoff-${process.pid}-${Date.now()}.snap`);
    try {
      writeSnapshot(snapshotPath, serializeSessions({ sessions: liveSessions, fdIndexBySessionId, screens }));
    } catch (err) {
      resumeAll();
      return { ok: false, reason: `snapshot write failed: ${(err as Error).message}` };
    }
    // process.argv[1] is the daemon bundle path the supervisor chose. For an
    // update, the bundle at that path has been replaced, so this loads the
    // new code.
    const scriptPath = process.argv[1];
    if (!scriptPath) {
      resumeAll();
      return { ok: false, reason: "process.argv[1] is empty" };
    }
    this.log({ t: "prepare-upgrade", n: liveSessions.length });
    let child: childProcess.ChildProcess;
    try {
      child = childProcess.spawn(
        process.execPath,
        [
          ...process.execArgv,
          scriptPath,
          "--handoff",
          `--snapshot=${snapshotPath}`,
          `--socket=${this.opts.socketPath}`,
          `--token-file=${this.opts.tokenFile}`,
          `--buffer-bytes=${this.store.bufferCapBytes}`,
          `--idle-ms=${this.opts.idleMs ?? DEFAULT_IDLE_MS}`,
        ],
        // The daemon's own env is already the allowlist the supervisor gave it.
        { stdio, env: process.env, detached: false },
      );
    } catch (err) {
      try {
        fs.unlinkSync(snapshotPath);
      } catch {
        // Keep the spawn error visible.
      }
      resumeAll();
      return { ok: false, reason: `successor spawn failed: ${(err as Error).message}` };
    }
    child.on("exit", (code) => this.log({ t: "successor-exit", code }));
    const result = await waitForHandoffAck(child);
    if (!result.ok) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      try {
        fs.unlinkSync(snapshotPath);
      } catch {
        // Already gone.
      }
      // The handoff failed: this daemon keeps serving.
      resumeAll();
      return result;
    }
    // Close and exit after the upgrade-prepared reply has flushed.
    setImmediate(() => void this.finalizeHandoff());
    return result;
  }

  private async finalizeHandoff(): Promise<void> {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    // killSessions=false: the successor now holds the master fds.
    await this.close({ killSessions: false, unlinkSocket: false });
    setTimeout(() => process.exit(0), 50).unref();
  }

  async close(opts: { killSessions?: boolean; unlinkSocket?: boolean } = {}): Promise<void> {
    const killSessions = opts.killSessions ?? true;
    this.idle.stop();
    for (const c of this.conns) c.socket.destroy();
    this.conns.clear();
    if (killSessions) {
      for (const session of this.store.all()) {
        try {
          session.pty.kill("SIGKILL");
        } catch {
          // Already dead.
        }
        try {
          session.pty.dispose();
        } catch {
          // Best effort.
        }
      }
    }
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    // A handoff leaves the path to the successor, which binds it again.
    if (opts.unlinkSocket ?? true) {
      try {
        fs.unlinkSync(this.opts.socketPath);
      } catch {
        // Ignore.
      }
    }
  }

  private onConnection(socket: net.Socket): void {
    const outboundBufferCap = this.opts.outboundBufferCap ?? DEFAULT_OUTBOUND_BUFFER_CAP_BYTES;
    const conn: ConnState = {
      socket,
      decoder: new FrameDecoder(),
      negotiated: null,
      upgradeOnly: false,
      subscriptions: new Set(),
      pausedSessions: new Set(),
      pauseTimer: null,
      send: (msg, payload) => writeMessage(socket, msg, payload, outboundBufferCap),
    };
    this.conns.add(conn);
    socket.on("drain", () => this.resumePausedSessions(conn));
    socket.on("data", (chunk) => {
      try {
        conn.decoder.push(chunk);
        for (const frame of conn.decoder.drain()) {
          this.dispatch(conn, frame.message as ClientMessage, frame.payload);
          if (socket.destroyed) return;
        }
      } catch (err) {
        // Before a valid hello, nothing is answered.
        if (conn.negotiated !== null || conn.upgradeOnly) conn.send({ type: "error", message: (err as Error).message, code: "EPROTO" });
        this.log({ t: "protocol-error" });
        socket.destroy();
      }
    });
    socket.on("close", () => this.dropConn(conn));
    socket.on("error", () => this.dropConn(conn));
  }

  private dispatch(conn: ConnState, msg: ClientMessage, payload: Uint8Array | null): void {
    // The hello comes first and must carry the token. Anything else, or a
    // wrong or missing token, closes the connection with no reply.
    if (conn.negotiated === null && !conn.upgradeOnly) {
      if (!msg || typeof msg !== "object" || msg.type !== "hello" || !tokenMatches(this.opts.token, (msg as HelloMessage).token)) {
        this.log({ t: "refused" });
        conn.socket.destroy();
        return;
      }
      const negotiated = pickProtocol(msg as HelloMessage);
      if (negotiated === null) {
        // A client from another version: say so, and allow only the update.
        conn.upgradeOnly = true;
        this.log({ t: "hello", code: "EVERSION" });
        conn.send({
          type: "error",
          message: `no compatible protocol; daemon ${this.opts.daemonVersion} supports ${SUPPORTED_PROTOCOL_VERSIONS.join(",")}`,
          code: "EVERSION",
        });
        return;
      }
      conn.negotiated = negotiated;
      this.log({ t: "hello" });
      conn.send({ type: "hello-ack", protocol: negotiated, daemonVersion: this.opts.daemonVersion, daemonPid: process.pid });
      return;
    }
    if (conn.upgradeOnly && msg.type !== "prepare-upgrade") {
      const mid = (msg as { id?: unknown }).id;
      conn.send({ type: "error", id: typeof mid === "string" ? mid : undefined, message: "only prepare-upgrade is allowed on this connection", code: "EVERSION" });
      return;
    }

    const ctx = this.handlerCtx();
    const id = (msg as { id?: unknown }).id;
    const sid = typeof id === "string" ? id : undefined;
    switch (msg.type) {
      case "hello": {
        conn.send({ type: "error", message: "duplicate hello", code: "EPROTO" });
        return;
      }
      case "open": {
        const reply = handleOpen(ctx, msg);
        this.log({ t: "open", id: sid, code: reply.type === "error" ? (reply.code ?? "error") : null });
        conn.send(reply);
        this.idle.update(this.store.liveCount());
        return;
      }
      case "input": {
        const reply = handleInput(ctx, msg, payload);
        if (reply) {
          this.log({ t: "input", id: sid, code: reply.type === "error" ? (reply.code ?? "error") : null });
          conn.send(reply);
        }
        return;
      }
      case "colors": {
        // Accepted for wire compatibility; the headless screen needs no palette.
        return;
      }
      case "resize": {
        const reply = handleResize(ctx, msg);
        if (reply) conn.send(reply);
        return;
      }
      case "close": {
        const reply = handleClose(ctx, msg);
        this.log({ t: "close", id: sid, code: reply.type === "error" ? (reply.code ?? "error") : null });
        conn.send(reply);
        this.idle.update(this.store.liveCount());
        return;
      }
      case "list": {
        conn.send(handleList(ctx));
        return;
      }
      case "subscribe": {
        this.log({ t: "subscribe", id: sid });
        void handleSubscribe(ctx, conn, msg).catch(() => conn.send({ type: "error", id: sid, message: "subscribe failed", code: "EREPLAY" }));
        return;
      }
      case "unsubscribe": {
        handleUnsubscribe(conn, msg);
        return;
      }
      case "prepare-upgrade": {
        this.prepareUpgrade()
          .then((result) => conn.send({ type: "upgrade-prepared", result }))
          .catch((err) =>
            conn.send({ type: "upgrade-prepared", result: { ok: false, reason: `prepareUpgrade threw: ${(err as Error).message}` } }),
          );
        return;
      }
      default: {
        conn.send({ type: "error", message: `unknown op: ${String((msg as { type?: unknown }).type)}`, code: "EPROTO" });
        return;
      }
    }
  }

  private handlerCtx(): HandlerCtx {
    return { store: this.store, wireSession: (s) => this.wireSession(s), spawnPty: this.opts.spawnPty };
  }

  /** Pipe a session's PTY events to every connection subscribed to it. */
  private wireSession(session: Session): void {
    const pauseThreshold = this.opts.outboundPauseThreshold ?? DEFAULT_OUTBOUND_PAUSE_THRESHOLD_BYTES;
    session.pty.onData((chunk) => {
      if (chunk.byteLength === 0) return;
      const seq = this.store.appendOutput(session, chunk);
      const out: ServerMessage = { type: "output", id: session.id, seq };
      let congested = false;
      for (const c of this.conns) {
        if (!c.subscriptions.has(session.id)) continue;
        c.send(out, chunk);
        if (!c.socket.destroyed && c.socket.writableLength > pauseThreshold) {
          c.pausedSessions.add(session.id);
          this.armPauseTimer(c);
          congested = true;
        }
      }
      if (congested) session.pty.pause();
    });
    session.pty.onExit((info) => {
      session.exited = true;
      session.exitCode = info.code;
      session.exitSignal = info.signal;
      try {
        session.pty.dispose();
      } catch {
        // Continue cleanup.
      }
      // A recycled id: never let a stale exit reach the replacement.
      if (this.store.get(session.id) !== session) return;
      this.log({ t: "exit", id: session.id, code: info.code });
      const ev: ServerMessage = { type: "exit", id: session.id, code: info.code, signal: info.signal };
      for (const c of this.conns) {
        if (c.subscriptions.has(session.id)) {
          c.send(ev);
          c.subscriptions.delete(session.id);
        }
        c.pausedSessions.delete(session.id);
        if (c.pausedSessions.size === 0) this.clearPauseTimer(c);
      }
      // Keep the ended session's screen briefly, so a subscriber that
      // arrives just after (the open-then-subscribe race) still gets the last
      // screen and the exit; then drop it, as Paradev does.
      const t = setTimeout(() => {
        if (this.store.get(session.id) === session) this.store.delete(session.id);
      }, EXIT_GRACE_MS);
      t.unref();
      this.idle.update(this.store.liveCount());
    });
  }

  private dropConn(conn: ConnState): void {
    if (!this.conns.delete(conn)) return;
    this.resumePausedSessions(conn);
  }

  private armPauseTimer(conn: ConnState): void {
    if (conn.pauseTimer) return;
    const timeoutMs = this.opts.pausedConnTimeoutMs ?? DEFAULT_PAUSED_CONN_TIMEOUT_MS;
    conn.pauseTimer = setTimeout(() => {
      conn.pauseTimer = null;
      if (conn.socket.destroyed || conn.pausedSessions.size === 0) return;
      this.log({ t: "slow-subscriber-dropped", n: conn.pausedSessions.size });
      conn.socket.destroy();
    }, timeoutMs);
    conn.pauseTimer.unref();
  }

  private clearPauseTimer(conn: ConnState): void {
    if (!conn.pauseTimer) return;
    clearTimeout(conn.pauseTimer);
    conn.pauseTimer = null;
  }

  private resumePausedSessions(conn: ConnState): void {
    this.clearPauseTimer(conn);
    for (const id of conn.pausedSessions) {
      conn.pausedSessions.delete(id);
      let heldElsewhere = false;
      for (const other of this.conns) {
        if (other !== conn && other.pausedSessions.has(id)) {
          heldElsewhere = true;
          break;
        }
      }
      if (heldElsewhere) continue;
      const session = this.store.get(id);
      if (session && !session.exited) session.pty.resume();
    }
  }
}

/** Wait for the successor's ack over IPC: ok on upgrade-ack, else a reason. */
const HANDOFF_ACK_TIMEOUT_MS = 5_000;
function waitForHandoffAck(child: childProcess.ChildProcess): Promise<{ ok: true; successorPid: number } | { ok: false; reason: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (r: { ok: true; successorPid: number } | { ok: false; reason: string }) => {
      if (settled) return;
      settled = true;
      child.removeListener("message", onMessage);
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
      child.removeListener("disconnect", onDisconnect);
      clearTimeout(timer);
      resolve(r);
    };
    const onMessage = (raw: unknown) => {
      const msg = raw as Partial<HandoffMessage>;
      if (msg && typeof msg === "object" && msg.type === "upgrade-ack") {
        const pid = (msg as { successorPid?: unknown }).successorPid;
        if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) settle({ ok: false, reason: "successor sent an invalid ack" });
        else settle({ ok: true, successorPid: pid });
      } else if (msg && typeof msg === "object" && msg.type === "upgrade-nak") {
        settle({ ok: false, reason: (msg as { reason?: string }).reason ?? "successor refused" });
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) =>
      settle({ ok: false, reason: `successor exited before ack (code=${code} signal=${signal})` });
    const onError = (err: Error) => settle({ ok: false, reason: `successor spawn error: ${err.message}` });
    const onDisconnect = () => settle({ ok: false, reason: "successor IPC disconnected before ack" });
    child.on("message", onMessage);
    child.on("exit", onExit);
    child.on("error", onError);
    child.on("disconnect", onDisconnect);
    const timer = setTimeout(() => settle({ ok: false, reason: `successor ack timed out after ${HANDOFF_ACK_TIMEOUT_MS}ms` }), HANDOFF_ACK_TIMEOUT_MS);
  });
}

function pickProtocol(hello: HelloMessage): number | null {
  const supported = new Set(SUPPORTED_PROTOCOL_VERSIONS);
  let best: number | null = null;
  for (const v of Array.isArray(hello.protocols) ? hello.protocols : []) {
    if (supported.has(v) && (best === null || v > best)) best = v;
  }
  return best;
}

function writeMessage(socket: net.Socket, msg: ServerMessage, payload?: Uint8Array, outboundBufferCap = DEFAULT_OUTBOUND_BUFFER_CAP_BYTES): void {
  if (socket.destroyed) return;
  if (socket.writableLength > outboundBufferCap) {
    socket.destroy();
    return;
  }
  socket.write(encodeFrame(msg, payload));
  if (socket.writableLength > outboundBufferCap) socket.destroy();
}
