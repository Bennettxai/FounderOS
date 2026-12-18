/**
 * The BUILD chat: one headless `claude -p` run per message, streamed back as
 * parsed events. Text arrives token by token; a burst of tokens is merged into
 * one event per frame (delta-batcher.ts). One run at a time per window; cancel
 * terminates the run's process group (it may have started MCP servers or
 * tools), then SIGKILLs it. spawn, PATH lookup and signals are injected so
 * this runs in plain tests.
 */
import type { Readable, Writable } from 'node:stream';
import { createLineSplitter, createStreamParser, type ChatEvent } from '../../shared/stream-json';
import { buildClaudeArgs } from './args';
import { createDeltaBatcher, type DeltaBatcher } from './delta-batcher';

export type ChildLike = {
  pid?: number;
  stdin: Writable;
  stdout: Readable | null;
  stderr: Readable | null;
  on(event: 'close', cb: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: 'error', cb: (err: Error) => void): unknown;
};

export type SpawnChild = (file: string, args: string[], opts: { cwd: string; env: Record<string, string> }) => ChildLike;

export type ChatRunnerDeps = {
  spawn: SpawnChild;
  /** Absolute path of `claude`, or null when it is not installed. */
  resolveClaude: () => Promise<string | null>;
  env: () => Record<string, string>;
  emit: (owner: number, runId: string, event: ChatEvent) => void;
  signalGroup: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void;
  killGraceMs?: number;
  /** How long streamed text waits to be merged into one event (about a frame). */
  deltaBatchMs?: number;
};

export type StartRequest = { current?(): boolean; message: string; sessionId: string | null; cwd: string };

type Run = {
  id: string;
  owner: number;
  child: ChildLike;
  splitter: ReturnType<typeof createLineSplitter>;
  parse: ReturnType<typeof createStreamParser>;
  /** Every event of the run goes through here, so batched text keeps its place in line. */
  out: DeltaBatcher;
  stderrTail: string;
  cancelled: boolean;
  done: boolean;
  killTimer: ReturnType<typeof setTimeout> | null;
};

export class ChatRunner {
  private readonly deps: ChatRunnerDeps;
  private readonly runs = new Map<string, Run>();
  private seq = 0;

  constructor(deps: ChatRunnerDeps) {
    this.deps = deps;
  }

  busy(owner: number): boolean {
    return [...this.runs.values()].some((r) => r.owner === owner && !r.done);
  }

  async start(owner: number, req: StartRequest): Promise<{ ok: true; runId: string } | { ok: false; error: string }> {
    const already = { ok: false as const, error: 'A chat run is already going. Cancel it first.' };
    if (this.busy(owner)) return already;
    const claude = await this.deps.resolveClaude();
    if (req.current && !req.current()) return { ok: false, error: 'The requesting page closed.' };
    if (!claude) return { ok: false, error: 'The claude CLI was not found on PATH.' };
    if (this.busy(owner)) return already;

    let args: string[];
    try {
      args = buildClaudeArgs(req.sessionId);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }

    let child: ChildLike;
    try {
      child = this.deps.spawn(claude, args, { cwd: req.cwd, env: this.deps.env() });
    } catch (err) {
      return { ok: false, error: `Could not start claude: ${(err as Error).message}` };
    }

    const id = `run-${++this.seq}`;
    const run: Run = {
      id,
      owner,
      child,
      splitter: createLineSplitter(),
      parse: createStreamParser(),
      out: createDeltaBatcher((e) => this.deps.emit(owner, id, e), { delayMs: this.deps.deltaBatchMs }),
      stderrTail: '',
      cancelled: false,
      done: false,
      killTimer: null,
    };
    this.runs.set(id, run);
    const emit = (e: ChatEvent) => run.out.push(e);

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      for (const line of run.splitter.push(String(chunk))) for (const e of run.parse(line)) emit(e);
    });
    child.stderr?.on('data', (chunk: string) => {
      run.stderrTail = (run.stderrTail + String(chunk)).slice(-4000);
    });
    child.on('error', (err) => {
      if (run.done) return;
      emit({ kind: 'error', message: `claude: ${err.message}` });
      this.finish(run, null, null);
    });
    // 'close' fires after stdout is drained, so no output is lost.
    child.on('close', (code, signal) => this.finish(run, code, signal));
    child.stdin.on('error', () => {
      if (!run.done && !run.cancelled) emit({ kind: 'error', message: 'Could not send the prompt to Claude.' });
    });
    child.stdin.end(req.message);

    return { ok: true, runId: id };
  }

  cancel(owner: number, runId: string): boolean {
    const run = this.runs.get(runId);
    if (!run || run.owner !== owner || run.done) return false;
    run.cancelled = true;
    const pid = run.child.pid;
    if (pid !== undefined) {
      this.signal(pid, 'SIGTERM');
      run.killTimer = setTimeout(() => this.signal(pid, 'SIGKILL'), this.deps.killGraceMs ?? 2000);
    }
    return true;
  }

  cancelAll(): void {
    for (const run of [...this.runs.values()]) this.cancel(run.owner, run.id);
  }

  private signal(pid: number, sig: 'SIGTERM' | 'SIGKILL'): void {
    try {
      this.deps.signalGroup(pid, sig);
    } catch {
      // already gone
    }
  }

  private finish(run: Run, code: number | null, signal: NodeJS.Signals | null): void {
    if (run.done) return;
    run.done = true;
    if (run.killTimer !== null) clearTimeout(run.killTimer);
    const emit = (e: ChatEvent) => run.out.push(e);
    for (const line of run.splitter.flush()) for (const e of run.parse(line)) emit(e);
    const stderr = run.stderrTail.trim();
    if (code !== 0 && !run.cancelled && stderr) emit({ kind: 'stderr', text: stderr });
    emit({ kind: 'exit', code, signal, cancelled: run.cancelled }); // flushes any text still waiting
    run.out.dispose();
    this.runs.delete(run.id);
  }
}
