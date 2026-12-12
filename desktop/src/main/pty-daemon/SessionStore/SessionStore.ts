// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/SessionStore/SessionStore.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: every output chunk gets a per-session monotonic seq;
// each session keeps a headless xterm (@xterm/headless, 1,000 lines of
// scrollback) fed the same bytes, so a subscriber gets the serialized screen
// (@xterm/addon-serialize) and then the ring after it (T-02); the 64-session
// cap; TerminalModes and TerminalColors are replaced by the headless screen.

import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal } from "@xterm/headless";
import type { Pty } from "../Pty";
import { LIMITS, type SessionInfo } from "../protocol";

export interface RingChunk {
  seq: number;
  chunk: Buffer;
}

export interface Session {
  id: string;
  pty: Pty;
  /** The screen, fed every output byte. Never answers the PTY. */
  screen: Terminal;
  serializer: SerializeAddon;
  /** Ring buffer for replay on attach; in memory only, never persisted. */
  ring: RingChunk[];
  ringBytes: number;
  ringCap: number;
  /** The last output chunk's seq (0 before any output). */
  seq: number;
  /** The last seq the screen has parsed. */
  parsedSeq: number;
  exited: boolean;
  exitCode: number | null;
  exitSignal: number | null;
}

export interface SessionStoreOptions {
  bufferCap?: number;
  maxSessions?: number;
}

export interface AddOptions {
  /** A handoff successor continues the predecessor's seq. */
  seq?: number;
  /** A handoff successor restores the predecessor's serialized screen. */
  screen?: string;
  ring?: RingChunk[];
}

export class SessionLimitError extends Error {
  readonly code = "ELIMIT";
}

/**
 * In-memory map of live sessions. Daemon-local state; nothing is persisted
 * except through a handoff snapshot (./snapshot.ts).
 *
 * The ring is a FIFO of output chunks per session, capped by total bytes
 * (64 KB, Paradev's --buffer-bytes default). Past the cap the oldest chunks
 * go. The screen keeps 1,000 lines of scrollback, so a reattached pane shows
 * the same screen even when the ring has rolled over.
 */
export class SessionStore {
  private readonly sessions = new Map<string, Session>();
  private readonly bufferCap: number;
  private readonly maxSessions: number;

  /** Retention this store was configured with, for handoff to a successor. */
  get bufferCapBytes(): number {
    return this.bufferCap;
  }

  constructor(opts: SessionStoreOptions = {}) {
    this.bufferCap = opts.bufferCap ?? LIMITS.ringBytes;
    this.maxSessions = opts.maxSessions ?? LIMITS.sessions;
  }

  /** Live (not exited) sessions; the 64-session cap counts these. */
  liveCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (!s.exited) n++;
    return n;
  }

  add(id: string, pty: Pty, opts: AddOptions = {}): Session {
    if (this.sessions.has(id)) throw new Error(`session already exists: ${id}`);
    if (this.liveCount() >= this.maxSessions) {
      throw new SessionLimitError(`at most ${this.maxSessions} terminals can run at once`);
    }
    const screen = new Terminal({
      cols: pty.meta.cols,
      rows: pty.meta.rows,
      scrollback: LIMITS.scrollback,
      allowProposedApi: true,
    });
    const serializer = new SerializeAddon();
    screen.loadAddon(serializer as never);
    const seq = opts.seq ?? 0;
    const session: Session = {
      id,
      pty,
      screen,
      serializer,
      ring: [],
      ringBytes: 0,
      ringCap: this.bufferCap,
      seq,
      parsedSeq: seq,
      exited: false,
      exitCode: null,
      exitSignal: null,
    };
    if (opts.screen) screen.write(opts.screen);
    for (const r of opts.ring ?? []) {
      session.ring.push(r);
      session.ringBytes += r.chunk.byteLength;
    }
    this.trim(session);
    this.sessions.set(id, session);
    return session;
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  delete(id: string): boolean {
    const s = this.sessions.get(id);
    if (s) s.screen.dispose();
    return this.sessions.delete(id);
  }

  list(): SessionInfo[] {
    const out: SessionInfo[] = [];
    for (const s of this.sessions.values()) {
      out.push({ id: s.id, pid: s.pty.pid, cols: s.pty.meta.cols, rows: s.pty.meta.rows, alive: !s.exited, seq: s.seq });
    }
    return out;
  }

  all(): IterableIterator<Session> {
    return this.sessions.values();
  }

  size(): number {
    return this.sessions.size;
  }

  /** Append output: gives it the next seq, feeds the screen, evicts past the cap. */
  appendOutput(session: Session, chunk: Buffer): number {
    const seq = ++session.seq;
    session.ring.push({ seq, chunk });
    session.ringBytes += chunk.byteLength;
    this.trim(session);
    session.screen.write(chunk, () => {
      if (seq > session.parsedSeq) session.parsedSeq = seq;
    });
    return seq;
  }

  /** Resize the screen with the PTY, so the snapshot wraps as the pane does. */
  resize(session: Session, cols: number, rows: number): void {
    try {
      session.screen.resize(cols, rows);
    } catch {
      // A disposed screen (exited session) has nothing to resize.
    }
  }

  /**
   * The screen as of the last parsed chunk: waits for the parser to catch
   * up with every chunk written so far, then serializes. Output that
   * arrives meanwhile gets a higher seq and stays in the ring.
   */
  async screenSnapshot(session: Session): Promise<{ screen: string; seq: number }> {
    await new Promise<void>((resolve) => session.screen.write("", resolve));
    return { screen: session.serializer.serialize({ scrollback: LIMITS.scrollback }), seq: session.parsedSeq };
  }

  /**
   * Ring chunks after `seq`, or null when the ring no longer reaches back
   * that far (the caller then snapshots again).
   */
  ringAfter(session: Session, seq: number): RingChunk[] | null {
    const after = session.ring.filter((r) => r.seq > seq);
    if (seq < session.seq && (after.length === 0 || after[0]!.seq !== seq + 1)) return null;
    return after;
  }

  /** The ring's bytes in order (handoff, tests). */
  ringBytes(session: Session): Buffer {
    return Buffer.concat(session.ring.map((r) => r.chunk));
  }

  private trim(session: Session): void {
    while (session.ringBytes > session.ringCap && session.ring.length > 0) {
      const head = session.ring.shift();
      if (head) session.ringBytes -= head.chunk.byteLength;
    }
  }
}
