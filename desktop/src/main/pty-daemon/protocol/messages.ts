// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/protocol/messages.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: hello carries the daemon token; output and
// replay-complete carry seq; replay-complete carries no mode snapshot
// (the headless screen replaces TerminalModes); colors is accepted and
// ignored; no new message types (T §3.1).
//
// Message schemas for the pty-daemon Unix socket protocol. Wire format: see
// ./framing.ts. Each frame carries a JSON header and an optional binary
// payload tail. PTY input and output bytes ride in the payload tail.

export interface SessionMeta {
  shell: string;
  argv: string[];
  cwd?: string;
  env?: Record<string, string>;
  cols: number;
  rows: number;
}

export interface SessionInfo {
  id: string;
  pid: number;
  cols: number;
  rows: number;
  alive: boolean;
  /** The last output seq; the screen a subscriber gets is at or after it. */
  seq: number;
}

// ---------- Handshake ----------

export interface HelloMessage {
  type: "hello";
  protocols: number[];
  clientVersion?: string;
  /** The 32-byte daemon token, hex (FounderOS, T-03). */
  token: string;
}

export interface HelloAckMessage {
  type: "hello-ack";
  protocol: number;
  daemonVersion: string;
  /** The daemon process that accepted the connection. */
  daemonPid?: number;
}

// ---------- Client -> Daemon ----------

export interface OpenMessage {
  type: "open";
  id: string;
  meta: SessionMeta;
}

/** Bytes ride in the frame's binary tail; this message just names the session. */
export interface InputMessage {
  type: "input";
  id: string;
}

/** Accepted for wire compatibility and ignored: FounderOS's screen is the headless xterm. */
export interface ColorsMessage {
  type: "colors";
  id: string;
  colors?: unknown;
  resetOverrides?: boolean;
}

export interface ResizeMessage {
  type: "resize";
  id: string;
  cols: number;
  rows: number;
}

export interface CloseMessage {
  type: "close";
  id: string;
  signal?: "SIGINT" | "SIGTERM" | "SIGKILL" | "SIGHUP";
}

export interface ListMessage {
  type: "list";
}

export interface SubscribeMessage {
  type: "subscribe";
  id: string;
  /** If true, send the serialized screen and the ring after it before live output. */
  replay: boolean;
}

export interface UnsubscribeMessage {
  type: "unsubscribe";
  id: string;
}

/**
 * The supervisor asks the daemon to start a successor from the bundle now on
 * disk and hand it every PTY master fd. Answered with `upgrade-prepared`.
 */
export interface PrepareUpgradeMessage {
  type: "prepare-upgrade";
}

// ---------- Daemon -> Client ----------

export interface OpenOkMessage {
  type: "open-ok";
  id: string;
  pid: number;
}

/**
 * Bytes ride in the frame's binary tail. `seq` is per session and
 * monotonic. `replay: "screen"` marks the serialized screen a subscribe
 * answers with first (its seq is the last output it includes); `"ring"`
 * marks ring bytes replayed after it; live output has no `replay`.
 */
export interface OutputMessage {
  type: "output";
  id: string;
  seq: number;
  replay?: "screen" | "ring";
}

export interface ReplayCompleteMessage {
  type: "replay-complete";
  id: string;
  /** The last seq the replay covered; live output continues at seq + 1. */
  seq: number;
}

export interface ExitMessage {
  type: "exit";
  id: string;
  code: number | null;
  signal: number | null;
}

export interface ClosedMessage {
  type: "closed";
  id: string;
}

export interface ListReplyMessage {
  type: "list-reply";
  sessions: SessionInfo[];
}

export interface ErrorMessage {
  type: "error";
  id?: string;
  message: string;
  code?: string;
}

export interface UpgradePreparedMessage {
  type: "upgrade-prepared";
  result: { ok: true; successorPid: number } | { ok: false; reason: string };
}

// ---------- Unions ----------

export type ClientMessage =
  | HelloMessage
  | OpenMessage
  | InputMessage
  | ColorsMessage
  | ResizeMessage
  | CloseMessage
  | ListMessage
  | SubscribeMessage
  | UnsubscribeMessage
  | PrepareUpgradeMessage;

export type ServerMessage =
  | HelloAckMessage
  | OpenOkMessage
  | OutputMessage
  | ReplayCompleteMessage
  | ExitMessage
  | ClosedMessage
  | ListReplyMessage
  | ErrorMessage
  | UpgradePreparedMessage;

export const CLIENT_MESSAGE_TYPES = [
  "hello",
  "open",
  "input",
  "resize",
  "colors",
  "close",
  "list",
  "subscribe",
  "unsubscribe",
  "prepare-upgrade",
] as const satisfies readonly ClientMessage["type"][];

export const SERVER_MESSAGE_TYPES = [
  "hello-ack",
  "open-ok",
  "output",
  "replay-complete",
  "exit",
  "closed",
  "list-reply",
  "error",
  "upgrade-prepared",
] as const satisfies readonly ServerMessage["type"][];

/** The limits the daemon enforces (T §3.1, T-09). */
export const LIMITS = {
  sessions: 64,
  inputBytes: 64 * 1024,
  cols: { min: 2, max: 500 },
  rows: { min: 1, max: 300 },
  ringBytes: 64 * 1024,
  scrollback: 1000,
} as const;

export function clampCols(n: unknown): number {
  return clampInt(n, LIMITS.cols.min, LIMITS.cols.max, 80);
}
export function clampRows(n: unknown): number {
  return clampInt(n, LIMITS.rows.min, LIMITS.rows.max, 24);
}
function clampInt(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : dflt;
  return Math.min(hi, Math.max(lo, n));
}
