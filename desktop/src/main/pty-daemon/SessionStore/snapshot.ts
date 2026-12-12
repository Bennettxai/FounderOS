// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/SessionStore/snapshot.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: a session carries its seq, its serialized screen and
// its ring with seqs (so a reattach after an update is contiguous); modes and
// colors are gone with TerminalModes and TerminalColors; the file is 0600 in
// the daemon's own 0700 run folder, not the system temp folder.
//
// Handoff snapshot: the on-disk serialization of the SessionStore that the
// successor daemon reads on startup to rebuild its in-memory state. The
// kernel-side state (PTY master fds) flows through the successor's stdio;
// this file carries the daemon-side bookkeeping.
//
// On-disk format reuses the wire framing (see protocol/framing.ts):
//
//   [encodeFrame(handoffHeader)]
//   [encodeFrame(handoffSession_0, ringBytes_0)]
//   ...
//
// `version: 2` is FounderOS's; the snapshot is a transient file written by
// the predecessor and consumed moments later, so old versions aren't kept.

import * as fs from "node:fs";
import { encodeFrame, FrameDecoder } from "../protocol/framing";
import type { SessionMeta } from "../protocol";
import type { RingChunk, Session } from "./SessionStore";

export const SNAPSHOT_VERSION = 2;

interface HandoffHeaderMessage {
  type: "handoff-header";
  version: typeof SNAPSHOT_VERSION;
  writtenAt: number;
  sessionCount: number;
}

interface HandoffSessionMessage {
  type: "handoff-session";
  id: string;
  pid: number;
  meta: SessionMeta;
  /** Index in the successor's stdio array where this PTY's master fd sits. */
  fdIndex: number;
  seq: number;
  screen: string;
  /** Seq and byte length of each ring chunk; the bytes are the payload. */
  ring: [number, number][];
}

export interface SerializedSession {
  id: string;
  pid: number;
  meta: SessionMeta;
  fdIndex: number;
  seq: number;
  screen: string;
  ring: RingChunk[];
}

export interface HandoffSnapshot {
  version: typeof SNAPSHOT_VERSION;
  writtenAt: number;
  sessions: SerializedSession[];
}

export interface SerializeOptions {
  sessions: Iterable<Session>;
  /** Session id to stdio fd index in the successor. */
  fdIndexBySessionId: Map<string, number>;
  /** Each session's serialized screen (taken by the caller, which can wait for the parser). */
  screens: Map<string, string>;
}

export function serializeSessions(opts: SerializeOptions): HandoffSnapshot {
  const out: SerializedSession[] = [];
  for (const s of opts.sessions) {
    // Exited sessions don't survive handoff: they have no live PTY fd.
    if (s.exited) continue;
    const fdIndex = opts.fdIndexBySessionId.get(s.id);
    if (fdIndex === undefined) throw new Error(`no fdIndex assigned for session ${s.id}`);
    out.push({
      id: s.id,
      pid: s.pty.pid,
      meta: s.pty.meta,
      fdIndex,
      seq: s.seq,
      screen: opts.screens.get(s.id) ?? "",
      ring: s.ring.map((r) => ({ seq: r.seq, chunk: r.chunk })),
    });
  }
  return { version: SNAPSHOT_VERSION, writtenAt: Date.now(), sessions: out };
}

/** Atomic write: `<path>.tmp` then rename, mode 0600. */
export function writeSnapshot(path: string, snapshot: HandoffSnapshot): void {
  const tmp = `${path}.tmp`;
  const header: HandoffHeaderMessage = {
    type: "handoff-header",
    version: snapshot.version,
    writtenAt: snapshot.writtenAt,
    sessionCount: snapshot.sessions.length,
  };
  const parts: Buffer[] = [encodeFrame(header)];
  for (const s of snapshot.sessions) {
    const msg: HandoffSessionMessage = {
      type: "handoff-session",
      id: s.id,
      pid: s.pid,
      meta: s.meta,
      fdIndex: s.fdIndex,
      seq: s.seq,
      screen: s.screen,
      ring: s.ring.map((r) => [r.seq, r.chunk.byteLength]),
    };
    const bytes = Buffer.concat(s.ring.map((r) => r.chunk));
    parts.push(encodeFrame(msg, bytes.byteLength > 0 ? bytes : undefined));
  }
  fs.writeFileSync(tmp, Buffer.concat(parts), { mode: 0o600 });
  fs.renameSync(tmp, path);
}

export function readSnapshot(path: string): HandoffSnapshot {
  const raw = fs.readFileSync(path);
  const dec = new FrameDecoder();
  dec.push(raw);
  const frames = dec.drain();
  if (frames.length === 0) throw new Error("malformed handoff snapshot: no frames");
  const headerMsg = frames[0]?.message as Partial<HandoffHeaderMessage>;
  if (!headerMsg || headerMsg.type !== "handoff-header") throw new Error("malformed handoff snapshot: missing header frame");
  if (headerMsg.version !== SNAPSHOT_VERSION) {
    throw new Error(`unsupported snapshot version ${headerMsg.version} (expected ${SNAPSHOT_VERSION})`);
  }
  if (typeof headerMsg.writtenAt !== "number") throw new Error("malformed handoff snapshot: bad writtenAt");
  if (typeof headerMsg.sessionCount !== "number" || headerMsg.sessionCount !== frames.length - 1) {
    throw new Error("malformed handoff snapshot: session count mismatch");
  }
  const sessions: SerializedSession[] = [];
  for (let i = 1; i < frames.length; i++) {
    const frame = frames[i];
    if (!frame) continue;
    const m = frame.message as Partial<HandoffSessionMessage>;
    if (
      m.type !== "handoff-session" ||
      typeof m.id !== "string" ||
      typeof m.pid !== "number" ||
      typeof m.fdIndex !== "number" ||
      typeof m.seq !== "number" ||
      typeof m.screen !== "string" ||
      !Array.isArray(m.ring) ||
      typeof m.meta !== "object" ||
      m.meta === null
    ) {
      throw new Error(`malformed handoff snapshot: bad session frame at index ${i}`);
    }
    const payload = Buffer.from(frame.payload ?? new Uint8Array(0));
    const ring: RingChunk[] = [];
    let off = 0;
    for (const [seq, len] of m.ring) {
      ring.push({ seq, chunk: payload.subarray(off, off + len) });
      off += len;
    }
    sessions.push({ id: m.id, pid: m.pid, meta: m.meta as SessionMeta, fdIndex: m.fdIndex, seq: m.seq, screen: m.screen, ring });
  }
  return { version: SNAPSHOT_VERSION, writtenAt: headerMsg.writtenAt, sessions };
}

export function clearSnapshot(path: string): void {
  try {
    fs.unlinkSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}
