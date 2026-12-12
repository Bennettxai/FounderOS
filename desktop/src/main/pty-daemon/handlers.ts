// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/handlers/handlers.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: the limits (64 sessions, 64 KB per input, cols 2 to 500
// and rows 1 to 300, clamped); resize reaches the headless screen; subscribe
// answers with the serialized screen, then the ring after it, then
// replay-complete, all carrying seq, before any live output (T-02).

import { spawn as defaultSpawn, type Pty, type SpawnOptions } from "./Pty";
import {
  clampCols,
  clampRows,
  LIMITS,
  type CloseMessage,
  type InputMessage,
  type ListReplyMessage,
  type OpenMessage,
  type OpenOkMessage,
  type ResizeMessage,
  type ServerMessage,
  type SubscribeMessage,
  type UnsubscribeMessage,
} from "./protocol";
import { SessionLimitError, type Session, type SessionStore } from "./SessionStore";

/**
 * Per-connection state owned by the Server. `send` takes an optional
 * payload, the binary tail of the frame, for output.
 */
export interface Conn {
  subscriptions: Set<string>;
  send(message: ServerMessage, payload?: Uint8Array): void;
}

/** Wires a fresh session's PTY events into the broadcast set. */
export type SessionWirer = (session: Session) => void;

export interface HandlerCtx {
  store: SessionStore;
  wireSession: SessionWirer;
  /** Pluggable spawn for tests; real node-pty in production. */
  spawnPty?: (opts: SpawnOptions) => Pty;
}

function validMeta(msg: OpenMessage): string | null {
  const m = msg.meta as Partial<OpenMessage["meta"]> | undefined;
  if (typeof msg.id !== "string" || msg.id.length === 0 || msg.id.length > 64) return "bad session id";
  if (!m || typeof m !== "object") return "missing meta";
  if (typeof m.shell !== "string" || !m.shell.startsWith("/")) return "shell must be an absolute path";
  if (!Array.isArray(m.argv) || m.argv.some((a) => typeof a !== "string" || a.includes("\0"))) return "bad argv";
  if (m.cwd !== undefined && (typeof m.cwd !== "string" || !m.cwd.startsWith("/"))) return "cwd must be an absolute path";
  if (m.env !== undefined) {
    if (typeof m.env !== "object" || m.env === null) return "bad env";
    for (const [k, v] of Object.entries(m.env)) if (typeof v !== "string" || k.includes("\0") || v.includes("\0")) return "bad env";
  }
  return null;
}

export function handleOpen(ctx: HandlerCtx, msg: OpenMessage): ServerMessage {
  const bad = validMeta(msg);
  if (bad) return errorFor(typeof msg.id === "string" ? msg.id : undefined, bad, "EINVAL");
  const existing = ctx.store.get(msg.id);
  if (existing) {
    // An exited shell's id may be reused; a live one may not.
    if (existing.exited) ctx.store.delete(msg.id);
    else return errorFor(msg.id, `session already exists: ${msg.id}`, "EEXIST");
  }
  if (ctx.store.liveCount() >= LIMITS.sessions) {
    return errorFor(msg.id, `at most ${LIMITS.sessions} terminals can run at once`, "ELIMIT");
  }
  const meta = { ...msg.meta, cols: clampCols(msg.meta.cols), rows: clampRows(msg.meta.rows) };
  let session: Session | null = null;
  let pty: Pty | null = null;
  const spawnFn = ctx.spawnPty ?? defaultSpawn;
  try {
    pty = spawnFn({ meta });
    session = ctx.store.add(msg.id, pty);
    ctx.wireSession(session);
  } catch (err) {
    if (session) ctx.store.delete(session.id);
    if (pty) {
      // Never strand the process tree or the master fd on a partial open.
      try {
        pty.kill("SIGKILL");
      } catch {
        // Preserve the original open error.
      }
      try {
        pty.dispose();
      } catch {
        // Preserve the original open error.
      }
    }
    if (err instanceof SessionLimitError) return errorFor(msg.id, err.message, "ELIMIT");
    return errorFor(msg.id, (err as Error).message, "ESPAWN");
  }
  const reply: OpenOkMessage = { type: "open-ok", id: msg.id, pid: session.pty.pid };
  return reply;
}

/** `payload` is the bytes to write, from the frame's binary tail. */
export function handleInput(ctx: HandlerCtx, msg: InputMessage, payload: Uint8Array | null): ServerMessage | undefined {
  const session = ctx.store.get(msg.id);
  if (!session) return errorFor(msg.id, `unknown session: ${msg.id}`, "ENOENT");
  if (session.exited) return errorFor(msg.id, `session exited: ${msg.id}`, "EEXITED");
  if (!payload || payload.byteLength === 0) return undefined;
  if (payload.byteLength > LIMITS.inputBytes) {
    return errorFor(msg.id, `input is limited to ${LIMITS.inputBytes / 1024} KB at a time`, "EINPUT");
  }
  try {
    session.pty.write(Buffer.from(payload));
  } catch (err) {
    return errorFor(msg.id, (err as Error).message, "EWRITE");
  }
  return undefined;
}

export function handleResize(ctx: HandlerCtx, msg: ResizeMessage): ServerMessage | undefined {
  const session = ctx.store.get(msg.id);
  if (!session) return errorFor(msg.id, `unknown session: ${msg.id}`, "ENOENT");
  if (session.exited) return errorFor(msg.id, `session exited: ${msg.id}`, "EEXITED");
  const cols = clampCols(msg.cols);
  const rows = clampRows(msg.rows);
  try {
    session.pty.resize(cols, rows);
    ctx.store.resize(session, cols, rows);
  } catch (err) {
    return errorFor(msg.id, (err as Error).message, "ERESIZE");
  }
  return undefined;
}

export function handleClose(ctx: HandlerCtx, msg: CloseMessage): ServerMessage {
  const session = ctx.store.get(msg.id);
  if (!session) return errorFor(msg.id, `unknown session: ${msg.id}`, "ENOENT");
  let killError: unknown = null;
  try {
    // SIGHUP: "your terminal is going away". Interactive login shells trap
    // SIGTERM and stay alive.
    session.pty.kill(msg.signal ?? "SIGHUP");
  } catch (err) {
    killError = err;
  }
  try {
    session.pty.dispose();
  } catch {
    // Best effort; the kill escalation continues after the fd closes.
  }
  session.exited = true;
  if (killError) return errorFor(msg.id, (killError as Error).message, "EKILL");
  return { type: "closed", id: msg.id };
}

export function handleList(ctx: HandlerCtx): ListReplyMessage {
  return { type: "list-reply", sessions: ctx.store.list() };
}

/**
 * Subscribe a connection. With `replay`, the connection first gets the
 * serialized screen (`replay: "screen"`, seq P), then every ring chunk
 * after P (`replay: "ring"`), then `replay-complete`, and only then live
 * output. The subscription is added in the same tick as the last replay
 * frame, so nothing falls between replay and live.
 */
export async function handleSubscribe(ctx: HandlerCtx, conn: Conn, msg: SubscribeMessage): Promise<void> {
  const session = ctx.store.get(msg.id);
  if (!session) {
    conn.send(errorFor(msg.id, `unknown session: ${msg.id}`, "ENOENT"));
    return;
  }
  if (!msg.replay) {
    if (session.exited) conn.send({ type: "exit", id: msg.id, code: session.exitCode, signal: session.exitSignal });
    else conn.subscriptions.add(msg.id);
    return;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const snap = await ctx.store.screenSnapshot(session);
    if (ctx.store.get(msg.id) !== session) {
      conn.send(errorFor(msg.id, `unknown session: ${msg.id}`, "ENOENT"));
      return;
    }
    const after = ctx.store.ringAfter(session, snap.seq);
    if (after === null) continue; // the ring rolled past the snapshot meanwhile: snapshot again
    conn.send({ type: "output", id: msg.id, seq: snap.seq, replay: "screen" }, Buffer.from(snap.screen, "utf8"));
    for (const r of after) conn.send({ type: "output", id: msg.id, seq: r.seq, replay: "ring" }, r.chunk);
    const last = after.length > 0 ? after[after.length - 1]!.seq : snap.seq;
    conn.send({ type: "replay-complete", id: msg.id, seq: last });
    if (session.exited) {
      // It ended before this subscriber came: the last screen, then the exit.
      conn.send({ type: "exit", id: msg.id, code: session.exitCode, signal: session.exitSignal });
      return;
    }
    conn.subscriptions.add(msg.id);
    return;
  }
  conn.send(errorFor(msg.id, "the terminal is printing too fast to attach; try again", "EBUSY"));
}

export function handleUnsubscribe(conn: Conn, msg: UnsubscribeMessage): void {
  conn.subscriptions.delete(msg.id);
}

function errorFor(id: string | undefined, message: string, code?: string): ServerMessage {
  return { type: "error", id, message, code };
}
