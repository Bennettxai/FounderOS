// The terminal engine in Electron main (T §3.1, §3.3, D46): every terminal
// session, This Mac's included, runs in the PTY daemon; main keeps one
// connection, routes output to the windows attached to each session,
// classifies status from the bytes and the process tree, and reports when
// the daemon stops.
//
// - open: the daemon spawns the session; main subscribes for status.
// - attach: the window gets the screen (serialized) plus the ring after it,
//   as one string with its last seq, then live output after that seq. A
//   window that detaches (a cold canvas window, a closed pane) stops getting
//   output; the session runs on.
// - A daemon that stops (crash, reboot, killed) ends every session honestly:
//   reason daemon_stopped, never "still running".
//
// Output and input are never logged.

import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { clampCols, clampRows } from "../pty-daemon/protocol";
import type { DaemonClient, OutputEvent } from "./client";
import type { WorkspaceVars } from "./env";
import { ShellReady, SLOW_SHELL_MESSAGE } from "./shell-ready";
import { parseForegroundTable, StatusClassifier, type TermStatus } from "./status/classify";
import type { Supervisor } from "./supervisor";

export type EndReason = "exit" | "daemon_stopped" | "killed";

export interface Sink {
  output(data: string, seq: number): void;
  exit(code: number | null, reason: EndReason): void;
}

export interface OpenRequest {
  cwd: string;
  cols: number;
  rows: number;
  /** The program; the login shell when absent. */
  shell?: string;
  argv?: string[];
  env?: Record<string, string>;
  workspaceId?: string | null;
  workspace?: WorkspaceVars;
  presetId?: string | null;
  /** The harness binary's basename, for status. */
  harness?: string | null;
  harnessSessionId?: string | null;
  title?: string;
  origin: "term" | "local-pty";
  /** Typed once the shell is ready (T-11), e.g. a stdin-transport prompt. */
  typeWhenReady?: string | null;
}

export interface SessionSummary {
  id: string;
  pid: number;
  workspaceId: string | null;
  presetId: string | null;
  harnessSessionId: string | null;
  title: string;
  status: TermStatus;
  exited: boolean;
  endedReason: EndReason | null;
  exitCode: number | null;
  startedAt: number;
  origin: "term" | "local-pty";
}

interface Rec {
  id: string;
  pid: number;
  cwd: string;
  workspaceId: string | null;
  presetId: string | null;
  harness: string | null;
  harnessSessionId: string | null;
  title: string;
  origin: "term" | "local-pty";
  status: StatusClassifier;
  lastStatus: TermStatus;
  exited: boolean;
  endedReason: EndReason | null;
  exitCode: number | null;
  startedAt: number;
  sinks: Map<Sink, { fromSeq: number; dec: StringDecoder }>;
  ready: ShellReady | null;
}

interface Pending {
  screen: Buffer[];
  live: OutputEvent[];
}

export interface EngineDeps {
  supervisor: Pick<Supervisor, "ensure" | "attachExisting" | "current" | "available" | "quitCompletely" | "detach">;
  /** T-10's env for a session (the login shell's). */
  env: (o: { shell: string; workspace?: WorkspaceVars }) => Record<string, string>;
  loginShell: () => string;
  now?: () => number;
  /** One ps for every harness session; tests pass a fake. */
  foreground?: (pids: number[]) => Promise<Map<number, string[] | null>>;
  statusTickMs?: number;
}

export type StatusEvent = { sessionId: string; status: TermStatus; at: number };
export type ExitEvent = { sessionId: string; code: number | null; reason: EndReason };

export function psForeground(pids: number[]): Promise<Map<number, string[] | null>> {
  return new Promise((resolve) => {
    execFile("ps", ["-axo", "pid=,tpgid=,pgid=,comm="], { encoding: "utf8", timeout: 5000, maxBuffer: 10 * 1024 * 1024 }, (err, out) => {
      resolve(err ? new Map(pids.map((p) => [p, null])) : parseForegroundTable(out, pids));
    });
  });
}

export class TerminalEngine {
  private readonly recs = new Map<string, Rec>();
  private readonly pending = new Map<string, Pending>();
  private readonly attachQueue = new Map<string, Promise<unknown>>();
  private readonly wired = new WeakSet<DaemonClient>();
  private statusListeners = new Set<(e: StatusEvent) => void>();
  private exitListeners = new Set<(e: ExitEvent) => void>();
  private noticeListeners = new Set<(e: { sessionId: string; notice: string }) => void>();
  private tick: NodeJS.Timeout | null = null;
  private closing = false;
  private readonly now: () => number;

  constructor(private readonly deps: EngineDeps) {
    this.now = deps.now ?? Date.now;
  }

  onStatus(cb: (e: StatusEvent) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }
  onExit(cb: (e: ExitEvent) => void): () => void {
    this.exitListeners.add(cb);
    return () => this.exitListeners.delete(cb);
  }
  /** Pane notices, such as "The shell is slow to start." */
  onNotice(cb: (e: { sessionId: string; notice: string }) => void): () => void {
    this.noticeListeners.add(cb);
    return () => this.noticeListeners.delete(cb);
  }

  available(): { ok: true } | { ok: false; reason: string } {
    return this.deps.supervisor.available();
  }

  has(id: string): boolean {
    const r = this.recs.get(id);
    return !!r && !r.exited;
  }

  get(id: string): SessionSummary | null {
    const r = this.recs.get(id);
    return r ? summary(r) : null;
  }

  list(): SessionSummary[] {
    return [...this.recs.values()].filter((r) => r.origin === "term").map(summary);
  }

  /** Open a session. `isOperator` is the caller's check; nothing starts without it. */
  async open(o: OpenRequest, isOperator: () => Promise<boolean>): Promise<{ sessionId: string; pid: number }> {
    const client = await this.client(isOperator);
    const shell = o.shell ?? this.deps.loginShell();
    const argv = o.argv ?? loginArgs(shell);
    const env = o.env ?? this.deps.env({ shell: this.deps.loginShell(), workspace: o.workspace });
    const id = randomUUID();
    const { pid } = await client.open(id, { shell, argv, cwd: o.cwd, env, cols: clampCols(o.cols), rows: clampRows(o.rows) });
    const rec: Rec = {
      id,
      pid,
      cwd: o.cwd,
      workspaceId: o.workspaceId ?? null,
      presetId: o.presetId ?? null,
      harness: o.harness ?? null,
      harnessSessionId: o.harnessSessionId ?? null,
      title: o.title ?? "Terminal",
      origin: o.origin,
      status: new StatusClassifier({ harness: o.harness ?? null }),
      lastStatus: "idle",
      exited: false,
      endedReason: null,
      exitCode: null,
      startedAt: this.now(),
      sinks: new Map(),
      ready: o.typeWhenReady ? new ShellReady({ shellName: shell.split("/").pop() }) : null,
    };
    this.recs.set(id, rec);
    if (rec.ready && o.typeWhenReady) {
      const text = o.typeWhenReady;
      void rec.ready.ready.then((why) => {
        if (why === "cap") this.notice(id, SLOW_SHELL_MESSAGE);
        if (!rec.exited) client.input(id, text);
      });
    }
    // Main's own subscription: status and routing. Its replay is ignored.
    await client.subscribe(id).catch(() => undefined);
    this.ensureTick();
    return { sessionId: id, pid };
  }

  /**
   * Attach a window: the screen and ring as one string, with the last seq
   * they cover; then live output after it through `sink`.
   */
  attach(id: string, sink: Sink): Promise<{ snapshot: string; seq: number }> {
    const prev = this.attachQueue.get(id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => this.attachNow(id, sink));
    this.attachQueue.set(id, run);
    return run;
  }

  private async attachNow(id: string, sink: Sink): Promise<{ snapshot: string; seq: number }> {
    const rec = this.recs.get(id);
    const client = this.deps.supervisor.current;
    if (!rec || !client) throw new Error("That terminal isn't running.");
    if (rec.exited) {
      sink.exit(rec.exitCode, rec.endedReason ?? "exit");
      return { snapshot: "", seq: 0 };
    }
    const p: Pending = { screen: [], live: [] };
    this.pending.set(id, p);
    let seq: number;
    try {
      seq = (await client.subscribe(id)).seq;
    } finally {
      this.pending.delete(id);
    }
    const dec = new StringDecoder("utf8");
    const snapshot = dec.write(Buffer.concat(p.screen));
    rec.sinks.set(sink, { fromSeq: seq, dec });
    for (const e of p.live) this.deliver(rec, e);
    return { snapshot, seq };
  }

  detach(id: string, sink: Sink): void {
    this.recs.get(id)?.sinks.delete(sink);
  }

  /** Sinks attached to a session (tests, and "cold window holds no subscription"). */
  sinkCount(id: string): number {
    return this.recs.get(id)?.sinks.size ?? 0;
  }

  input(id: string, data: string): void {
    const rec = this.live(id);
    this.deps.supervisor.current?.input(rec.id, data);
  }

  resize(id: string, cols: number, rows: number): void {
    const rec = this.live(id);
    this.deps.supervisor.current?.resize(rec.id, clampCols(cols), clampRows(rows));
  }

  /** The user focused the pane: clears finished and needs attention (T-36). */
  focus(id: string): void {
    const rec = this.recs.get(id);
    if (!rec || rec.exited) return;
    this.emitStatus(rec, rec.status.focus(this.now()));
  }

  async kill(id: string): Promise<void> {
    const rec = this.recs.get(id);
    if (!rec || rec.exited) return;
    await this.deps.supervisor.current?.close(id, "SIGHUP");
  }

  /** End every This Mac session (local-pty origin): their windows are gone (app quit). */
  async endLocalPtys(): Promise<void> {
    const c = this.deps.supervisor.current;
    if (!c) return;
    await Promise.all(
      [...this.recs.values()].filter((r) => r.origin === "local-pty" && !r.exited).map((r) => c.close(r.id, "SIGHUP").catch(() => undefined)),
    );
  }

  /**
   * After a relaunch (T-06): connect to the daemon that kept running, if
   * any, and pick up its sessions. Starts nothing.
   */
  async restore(): Promise<number> {
    const c = await this.deps.supervisor.attachExisting();
    if (!c) return 0;
    this.wire(c);
    let n = 0;
    for (const s of await c.list()) {
      if (!s.alive || this.recs.has(s.id)) continue;
      this.recs.set(s.id, {
        id: s.id,
        pid: s.pid,
        cwd: "",
        workspaceId: null,
        presetId: null,
        harness: null,
        harnessSessionId: null,
        title: "Terminal",
        origin: "term",
        status: new StatusClassifier(),
        lastStatus: "idle",
        exited: false,
        endedReason: null,
        exitCode: null,
        startedAt: this.now(),
        sinks: new Map(),
        ready: null,
      });
      await c.subscribe(s.id).catch(() => undefined);
      n++;
    }
    return n;
  }

  /** Remember what main knows about a restored session (the layout's metadata). */
  describe(id: string, d: { workspaceId?: string | null; presetId?: string | null; harness?: string | null; harnessSessionId?: string | null; title?: string }): void {
    const r = this.recs.get(id);
    if (!r) return;
    if (d.workspaceId !== undefined) r.workspaceId = d.workspaceId;
    if (d.presetId !== undefined) r.presetId = d.presetId;
    if (d.harnessSessionId !== undefined) r.harnessSessionId = d.harnessSessionId;
    if (d.title) r.title = d.title.slice(0, 120);
    if (d.harness !== undefined && d.harness !== r.harness) {
      r.harness = d.harness;
      r.status = new StatusClassifier({ harness: d.harness });
      this.ensureTick();
    }
  }

  async quitCompletely(): Promise<void> {
    this.closing = true;
    try {
      await this.deps.supervisor.quitCompletely();
    } finally {
      this.closing = false;
    }
    this.endAll("killed");
  }

  /** App quit: drop the connection; the daemon and its sessions keep running. */
  detachAll(): void {
    this.closing = true;
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    this.deps.supervisor.detach();
  }

  cwdOf(id: string): string | null {
    return this.recs.get(id)?.cwd || null;
  }

  pidOf(id: string): number | null {
    const r = this.recs.get(id);
    return r && !r.exited ? r.pid : null;
  }

  liveSessions(): { id: string; pid: number; workspaceId: string | null }[] {
    return [...this.recs.values()].filter((r) => !r.exited).map((r) => ({ id: r.id, pid: r.pid, workspaceId: r.workspaceId }));
  }

  private live(id: string): Rec {
    const r = this.recs.get(id);
    if (!r || r.exited) throw new Error("That terminal isn't running.");
    return r;
  }

  private async client(isOperator: () => Promise<boolean>): Promise<DaemonClient> {
    const c = await this.deps.supervisor.ensure(isOperator);
    this.wire(c);
    return c;
  }

  private wire(c: DaemonClient): void {
    if (this.wired.has(c)) return;
    this.wired.add(c);
    c.onOutput((e) => this.onOutput(e));
    c.onExit((e) => {
      const rec = this.recs.get(e.id);
      if (!rec || rec.exited) return;
      this.end(rec, e.code, "exit");
    });
    c.onDisconnect(() => {
      // A detach (app quit) or Quit completely ends the connection on
      // purpose. Anything else means the daemon is gone, and so are its
      // sessions.
      if (this.closing) return;
      this.endAll("daemon_stopped");
    });
  }

  private onOutput(e: OutputEvent): void {
    const p = this.pending.get(e.id);
    if (e.replay) {
      if (p) p.screen.push(e.data);
      return;
    }
    const rec = this.recs.get(e.id);
    if (!rec) return;
    rec.ready?.feed(e.data);
    this.emitStatus(rec, rec.status.output(e.data, this.now()));
    if (p) p.live.push(e);
    else this.deliver(rec, e);
  }

  private deliver(rec: Rec, e: OutputEvent): void {
    for (const [sink, s] of rec.sinks) {
      if (e.seq <= s.fromSeq) continue;
      s.fromSeq = e.seq;
      const text = s.dec.write(e.data);
      if (text) sink.output(text, e.seq);
    }
  }

  private end(rec: Rec, code: number | null, reason: EndReason): void {
    rec.exited = true;
    rec.exitCode = code;
    rec.endedReason = reason;
    rec.ready?.cancel();
    this.emitStatus(rec, rec.status.exit(code, { session: true }, this.now()));
    for (const sink of rec.sinks.keys()) sink.exit(code, reason);
    rec.sinks.clear();
    for (const l of this.exitListeners) l({ sessionId: rec.id, code, reason });
  }

  private endAll(reason: EndReason): void {
    for (const rec of this.recs.values()) if (!rec.exited) this.end(rec, null, reason);
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
  }

  private emitStatus(rec: Rec, s: TermStatus): void {
    if (s === rec.lastStatus) return;
    rec.lastStatus = s;
    const at = this.now();
    for (const l of this.statusListeners) l({ sessionId: rec.id, status: s, at });
  }

  private notice(sessionId: string, notice: string): void {
    for (const l of this.noticeListeners) l({ sessionId, notice });
  }

  private ensureTick(): void {
    if (this.tick) return;
    this.tick = setInterval(() => void this.statusTick(), this.deps.statusTickMs ?? 1000);
    this.tick.unref?.();
  }

  /** Once a second: one ps for every live harness session, then evaluate all. */
  async statusTick(): Promise<void> {
    const live = [...this.recs.values()].filter((r) => !r.exited);
    const harnessed = live.filter((r) => r.harness);
    const fg = harnessed.length > 0 ? await (this.deps.foreground ?? psForeground)(harnessed.map((r) => r.pid)) : new Map<number, string[] | null>();
    const now = this.now();
    for (const r of live) {
      if (r.exited) continue;
      const s = r.harness ? r.status.foreground(fg.get(r.pid) ?? null, now) : r.status.evaluate(now);
      this.emitStatus(r, s);
    }
  }
}

function loginArgs(shell: string): string[] {
  const n = shell.split("/").pop() ?? "";
  if (n === "fish") return ["--login"];
  if (n === "zsh" || n === "bash" || n === "sh") return ["-l"];
  return [];
}

function summary(r: Rec): SessionSummary {
  return {
    id: r.id,
    pid: r.pid,
    workspaceId: r.workspaceId,
    presetId: r.presetId,
    harnessSessionId: r.harnessSessionId,
    title: r.title,
    status: r.lastStatus,
    exited: r.exited,
    endedReason: r.endedReason,
    exitCode: r.exitCode,
    startedAt: r.startedAt,
    origin: r.origin,
  };
}
