// The daemon client (T §3.1): Electron main's one connection to the PTY
// daemon over its 0600 Unix socket. Only main connects; the renderer talks
// to main over fos:term:* (ipc.ts).
//
// The protocol has no request ids, so replies are matched by type and
// session id, first in first out: open -> open-ok or error(id); close ->
// closed or error(id); list -> list-reply; prepare-upgrade ->
// upgrade-prepared. Output, replay-complete and exit go to the listeners.
//
// Never logs input or output bytes.

import * as net from "node:net";
import {
  CURRENT_PROTOCOL_VERSION,
  encodeFrame,
  FrameDecoder,
  type ClientMessage,
  type HelloAckMessage,
  type ServerMessage,
  type SessionInfo,
  type SessionMeta,
  type UpgradePreparedMessage,
} from "../pty-daemon/protocol";

export type OutputEvent = { id: string; seq: number; replay?: "screen" | "ring"; data: Buffer };
export type ExitEvent = { id: string; code: number | null; signal: number | null };

export class DaemonError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

type Waiter = { match: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void; reject: (e: Error) => void };

export interface DaemonClientOptions {
  socketPath: string;
  token: Buffer;
  /** How long the hello may take (a stale socket answers nothing). */
  helloTimeoutMs?: number;
  protocols?: number[];
}

export type HelloResult = { ok: true; ack: HelloAckMessage } | { ok: false; code: string; message: string };

export class DaemonClient {
  private socket: net.Socket | null = null;
  private readonly decoder = new FrameDecoder();
  private waiters: Waiter[] = [];
  private outputListeners = new Set<(e: OutputEvent) => void>();
  private exitListeners = new Set<(e: ExitEvent) => void>();
  private replayListeners = new Set<(e: { id: string; seq: number }) => void>();
  private closeListeners = new Set<() => void>();
  private closed = false;
  ack: HelloAckMessage | null = null;

  constructor(private readonly opts: DaemonClientOptions) {}

  /**
   * Connect and say hello. Resolves with the ack, or with the daemon's
   * EVERSION error (the connection then stays open for prepareUpgrade).
   * Rejects when nothing answers in time or the daemon hangs up (a wrong
   * token gets no reply).
   */
  async connect(): Promise<HelloResult> {
    const socket = net.createConnection(this.opts.socketPath);
    this.socket = socket;
    socket.on("data", (chunk) => this.onData(chunk));
    socket.on("close", () => this.handleClose());
    socket.on("error", () => this.handleClose());
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("error", (e) => reject(e));
    });
    const reply = this.expect(
      (m) => m.type === "hello-ack" || (m.type === "error" && m.id === undefined),
      this.opts.helloTimeoutMs ?? 1000,
    );
    this.write({
      type: "hello",
      protocols: this.opts.protocols ?? [CURRENT_PROTOCOL_VERSION],
      token: this.opts.token.toString("hex"),
      clientVersion: "founderos-main",
    });
    const m = await reply;
    if (m.type === "hello-ack") {
      this.ack = m;
      return { ok: true, ack: m };
    }
    const e = m as Extract<ServerMessage, { type: "error" }>;
    return { ok: false, code: e.code ?? "error", message: e.message };
  }

  get connected(): boolean {
    return !!this.socket && !this.socket.destroyed && !this.closed;
  }

  onOutput(cb: (e: OutputEvent) => void): () => void {
    this.outputListeners.add(cb);
    return () => this.outputListeners.delete(cb);
  }
  onExit(cb: (e: ExitEvent) => void): () => void {
    this.exitListeners.add(cb);
    return () => this.exitListeners.delete(cb);
  }
  onReplayComplete(cb: (e: { id: string; seq: number }) => void): () => void {
    this.replayListeners.add(cb);
    return () => this.replayListeners.delete(cb);
  }
  onDisconnect(cb: () => void): () => void {
    this.closeListeners.add(cb);
    return () => this.closeListeners.delete(cb);
  }

  async open(id: string, meta: SessionMeta): Promise<{ pid: number }> {
    const reply = this.expect((m) => (m.type === "open-ok" || m.type === "error") && "id" in m && m.id === id, 10_000);
    this.write({ type: "open", id, meta });
    const m = await reply;
    if (m.type === "open-ok") return { pid: m.pid };
    const e = m as Extract<ServerMessage, { type: "error" }>;
    throw new DaemonError(e.message, e.code);
  }

  input(id: string, data: Buffer | string): void {
    this.write({ type: "input", id }, typeof data === "string" ? Buffer.from(data, "utf8") : data);
  }

  resize(id: string, cols: number, rows: number): void {
    this.write({ type: "resize", id, cols, rows });
  }

  async close(id: string, signal?: "SIGINT" | "SIGTERM" | "SIGKILL" | "SIGHUP"): Promise<void> {
    const reply = this.expect((m) => (m.type === "closed" || m.type === "error") && "id" in m && m.id === id, 5_000);
    this.write({ type: "close", id, ...(signal ? { signal } : {}) });
    const m = await reply;
    if (m.type === "error") {
      const e = m as Extract<ServerMessage, { type: "error" }>;
      if (e.code !== "ENOENT") throw new DaemonError(e.message, e.code);
    }
  }

  async list(): Promise<SessionInfo[]> {
    const reply = this.expect((m) => m.type === "list-reply", 5_000);
    this.write({ type: "list" });
    const m = await reply;
    return (m as Extract<ServerMessage, { type: "list-reply" }>).sessions;
  }

  /** Subscribe with replay: resolves at replay-complete with its seq. */
  async subscribe(id: string): Promise<{ seq: number }> {
    const reply = this.expect((m) => (m.type === "replay-complete" || m.type === "error") && "id" in m && m.id === id, 10_000);
    this.write({ type: "subscribe", id, replay: true });
    const m = await reply;
    if (m.type === "replay-complete") return { seq: m.seq };
    const e = m as Extract<ServerMessage, { type: "error" }>;
    throw new DaemonError(e.message, e.code);
  }

  unsubscribe(id: string): void {
    this.write({ type: "unsubscribe", id });
  }

  async prepareUpgrade(timeoutMs = 15_000): Promise<UpgradePreparedMessage["result"]> {
    const reply = this.expect((m) => m.type === "upgrade-prepared", timeoutMs);
    this.write({ type: "prepare-upgrade" });
    const m = await reply;
    return (m as UpgradePreparedMessage).result;
  }

  end(): void {
    this.socket?.destroy();
    this.handleClose();
  }

  private write(msg: ClientMessage, payload?: Buffer): void {
    if (!this.socket || this.socket.destroyed) throw new DaemonError("The terminal service isn't connected.", "ENOTCONN");
    this.socket.write(encodeFrame(msg, payload));
  }

  private expect(match: (m: ServerMessage) => boolean, timeoutMs: number): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      const w: Waiter = {
        match,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x !== w);
        reject(new DaemonError("The terminal service didn't answer in time.", "ETIMEDOUT"));
      }, timeoutMs);
      timer.unref?.();
      this.waiters.push(w);
    });
  }

  private onData(chunk: Buffer): void {
    try {
      this.decoder.push(chunk);
      for (const { message, payload } of this.decoder.drain()) this.dispatch(message as ServerMessage, payload);
    } catch {
      this.end();
    }
  }

  private dispatch(m: ServerMessage, payload: Uint8Array | null): void {
    if (m.type === "output") {
      const data = Buffer.from(payload ?? new Uint8Array(0));
      for (const l of this.outputListeners) l({ id: m.id, seq: m.seq, replay: m.replay, data });
      return;
    }
    if (m.type === "exit") {
      for (const l of this.exitListeners) l({ id: m.id, code: m.code, signal: m.signal });
      return;
    }
    if (m.type === "replay-complete") for (const l of this.replayListeners) l({ id: m.id, seq: m.seq });
    const i = this.waiters.findIndex((w) => w.match(m));
    if (i >= 0) {
      const [w] = this.waiters.splice(i, 1);
      w!.resolve(m);
    }
  }

  private handleClose(): void {
    if (this.closed) return;
    this.closed = true;
    const pending = this.waiters;
    this.waiters = [];
    for (const w of pending) w.reject(new DaemonError("The terminal service closed the connection.", "ECLOSED"));
    for (const l of this.closeListeners) l();
  }
}
