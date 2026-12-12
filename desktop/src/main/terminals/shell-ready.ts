// Shell-ready detection (T-11, T §3.2). A command is typed into a shell only
// after one of:
//   - an OSC 133 `A` prompt mark (ESC ] 133 ; A ... BEL or ST);
//   - 300 ms of quiet after the first output;
//   - a 5 s cap, after which the pane says "The shell is slow to start." and
//     the command is typed anyway.
// FounderOS never edits a shell rc file to add prompt marks.
//
// The evidence map is ported from https://github.com/ParadevAI/Paradev at
// 0d1dedac, packages/host-service/src/terminal/shell-ready-evidence.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: kept in memory only (no evidence file is written); the
// marker scan and the quiet and cap rules are FounderOS's.

export type ReadyReason = "osc133" | "quiet" | "cap";
export type ShellReadyEvidence = "delivered" | "missing";

export const QUIET_MS = 300;
export const CAP_MS = 5000;
export const SLOW_SHELL_MESSAGE = "The shell is slow to start.";

const OSC_133_A = "\x1b]133;A";

export interface Clock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(t: unknown): void;
}
const realClock: Clock = {
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
};

// Per shell basename, what launches on this machine have shown (in memory).
const evidence = new Map<string, ShellReadyEvidence>();
export function shellReadyEvidence(shellName: string): ShellReadyEvidence | null {
  return evidence.get(shellName) ?? null;
}
export function recordShellReadyEvidence(shellName: string, e: ShellReadyEvidence): void {
  evidence.set(shellName, e);
}
export function resetShellReadyEvidenceForTesting(): void {
  evidence.clear();
}

export interface ShellReadyOptions {
  shellName?: string;
  clock?: Clock;
  quietMs?: number;
  capMs?: number;
}

/**
 * Watches one session's output from its start. `ready` resolves once, with
 * the rule that fired. Feed every output chunk.
 */
export class ShellReady {
  readonly ready: Promise<ReadyReason>;
  private resolve!: (r: ReadyReason) => void;
  private done: ReadyReason | null = null;
  private tail = "";
  private sawOutput = false;
  private quietTimer: unknown = null;
  private readonly capTimer: unknown;
  private readonly clock: Clock;
  private readonly quietMs: number;

  constructor(private readonly opts: ShellReadyOptions = {}) {
    this.clock = opts.clock ?? realClock;
    this.quietMs = opts.quietMs ?? QUIET_MS;
    this.ready = new Promise((r) => (this.resolve = r));
    this.capTimer = this.clock.setTimeout(() => this.finish("cap"), opts.capMs ?? CAP_MS);
  }

  get reason(): ReadyReason | null {
    return this.done;
  }

  feed(chunk: string | Buffer): void {
    if (this.done) return;
    const text = typeof chunk === "string" ? chunk : chunk.toString("latin1");
    if (text.length === 0) return;
    const scan = this.tail + text;
    if (scan.includes(OSC_133_A)) {
      this.finish("osc133");
      return;
    }
    // Keep enough to find a mark split across chunks.
    this.tail = scan.slice(-(OSC_133_A.length - 1));
    this.sawOutput = true;
    if (this.quietTimer !== null) this.clock.clearTimeout(this.quietTimer);
    this.quietTimer = this.clock.setTimeout(() => this.finish("quiet"), this.quietMs);
  }

  /** Stop the timers (the session ended first). */
  cancel(): void {
    if (this.quietTimer !== null) this.clock.clearTimeout(this.quietTimer);
    this.clock.clearTimeout(this.capTimer);
  }

  private finish(r: ReadyReason): void {
    if (this.done) return;
    if (r === "quiet" && !this.sawOutput) return;
    this.done = r;
    this.cancel();
    if (this.opts.shellName) {
      if (r === "osc133") recordShellReadyEvidence(this.opts.shellName, "delivered");
      else if (shellReadyEvidence(this.opts.shellName) !== "delivered") recordShellReadyEvidence(this.opts.shellName, "missing");
    }
    this.resolve(r);
  }
}

/**
 * Types `text` once the shell is ready, never before. `slow` is called when
 * the cap fired (the pane shows SLOW_SHELL_MESSAGE).
 */
export async function typeWhenReady(ready: ShellReady, write: (data: string) => void, text: string, slow?: () => void): Promise<ReadyReason> {
  const r = await ready.ready;
  if (r === "cap") slow?.();
  write(text);
  return r;
}
