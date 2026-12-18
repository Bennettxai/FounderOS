/**
 * Terminal sessions: one node-pty process per TERMINAL tab, owned by the
 * window (webContents id) that opened it. node-pty itself is injected (see
 * main.ts) so this file runs in plain Node tests.
 *
 * Closing a session hangs up its process group, then SIGKILLs it if anything
 * is still alive after a grace period. The process-group kill and SIGKILL
 * escalation follow the approach of Paradev's pty-daemon
 * (packages/pty-daemon/src/Pty/Pty.ts, MIT, see THIRD_PARTY_NOTICES.md), much
 * simplified: no daemon, no process-table sweep. Sessions do not survive an
 * app restart in v0; that is the daemon's job in phase 2.
 */
import { presetLabel, presetLaunch, type PresetId } from '../../shared/presets';
import { createCoalescer, type Coalescer } from './coalescer';

export type Disposable = { dispose(): void };

/** The slice of node-pty's IPty this manager uses. */
export type PtyLike = {
  pid: number;
  onData(cb: (data: string) => void): Disposable;
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): Disposable;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
};

export type SpawnPty = (
  file: string,
  args: string[],
  opts: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> },
) => PtyLike;

export type ExitInfo = { exitCode: number | null; signal: number | null };

export type SessionInfo = {
  id: string;
  preset: PresetId;
  title: string;
  cwd: string;
  pid: number;
  owner: number;
};

export type PtyManagerDeps = {
  spawn: SpawnPty;
  /** Signal a whole process group (the shell is its group leader). */
  signalGroup: (pid: number, signal: 'SIGHUP' | 'SIGKILL') => void;
  onData: (owner: number, id: string, data: string) => void;
  onExit: (owner: number, id: string, info: ExitInfo) => void;
  killGraceMs?: number;
};

type Session = SessionInfo & {
  machineKey?: string;
  pty: PtyLike;
  subs: Disposable[];
  killTimer: ReturnType<typeof setTimeout> | null;
};

export type CreateRequest = {
  owner: number;
  preset: PresetId;
  cwd: string;
  /** Short name of the cwd for the tab title: "~", "FounderOS". */
  cwdLabel: string;
  cols: number;
  rows: number;
  shell: string;
  env: Record<string, string>;
  /** Main's validated interactive bridge. Its PTY owns only the client. */
  attach?: { file: string; args: string[]; screen?: string; machineKey?: string };
};

// Paradev opens a blank alternate screen before streaming. Its startup sequence
// can cross PTY chunks. Never replay old text on a later full-screen transition.
const PARADEV_START = '\x1b[?1049h\x1b[H';

export class PtyManager {
  private readonly deps: PtyManagerDeps;
  private readonly graceMs: number;
  private readonly sessions = new Map<string, Session>();
  private readonly out: Coalescer;
  private drainWaiters: Array<() => void> = [];
  private seq = 0;

  constructor(deps: PtyManagerDeps) {
    this.deps = deps;
    this.graceMs = deps.killGraceMs ?? 1000;
    this.out = createCoalescer((id, data) => {
      const s = this.sessions.get(id);
      if (s) this.deps.onData(s.owner, id, data);
    });
  }

  create(req: CreateRequest): SessionInfo {
    const { file, args } = req.attach ?? presetLaunch(req.preset, req.shell);
    const pty = this.deps.spawn(file, args, {
      name: 'xterm-256color',
      cols: req.cols,
      rows: req.rows,
      cwd: req.cwd,
      // Paradev refuses interactive attachments when launched from a CI environment.
      env: req.attach ? { ...req.env, CI: '0' } : req.env,
    });
    const id = `pty-${++this.seq}`;
    const session: Session = {
      id,
      preset: req.preset,
      title: `${presetLabel(req.preset)} · ${req.cwdLabel}`,
      cwd: req.cwd,
      pid: pty.pid,
      owner: req.owner,
      machineKey: req.attach?.machineKey,
      pty,
      subs: [],
      killTimer: null,
    };
    this.sessions.set(id, session);
    let screen = req.attach?.screen;
    let prefix = '';
    session.subs.push(pty.onData((data) => {
      if (screen) {
        const start = (prefix + data.slice(0, 1024)).indexOf(PARADEV_START);
        if (start !== -1) {
          const at = start + PARADEV_START.length - prefix.length;
          data = data.slice(0, at) + screen + data.slice(at);
        }
        if (start !== -1 || prefix.length + data.length >= 1024) {
          screen = undefined;
          prefix = '';
        } else prefix += data;
      }
      this.out.push(id, data);
    }));
    session.subs.push(
      pty.onExit((e) => this.handleExit(id, { exitCode: e.exitCode ?? null, signal: e.signal ?? null })),
    );
    return this.info(session);
  }

  write(owner: number, id: string, data: string): boolean {
    const s = this.owned(owner, id);
    if (!s) return false;
    s.pty.write(data);
    return true;
  }

  resize(owner: number, id: string, cols: number, rows: number): boolean {
    const s = this.owned(owner, id);
    if (!s) return false;
    try {
      s.pty.resize(cols, rows);
      return true;
    } catch {
      return false; // the process is exiting
    }
  }

  kill(owner: number, id: string): boolean {
    const s = this.owned(owner, id);
    if (!s) return false;
    this.terminate(s);
    return true;
  }

  /** End every session a window owns (it closed, crashed or reloaded). */
  killOwner(owner: number): number {
    const mine = [...this.sessions.values()].filter((s) => s.owner === owner);
    for (const s of mine) this.terminate(s);
    return mine.length;
  }

  /** End everything; resolves when all sessions exited, or after twice the grace period. */
  killAll(): Promise<void> {
    if (this.sessions.size === 0) return Promise.resolve();
    for (const s of [...this.sessions.values()]) this.terminate(s);
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.drainWaiters = this.drainWaiters.filter((w) => w !== finish);
        resolve();
      };
      const timer = setTimeout(finish, this.graceMs * 2);
      this.drainWaiters.push(finish);
    });
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => this.info(s));
  }

  hasConsole(key: string) {
    return [...this.sessions.values()].some(s => s.machineKey === key);
  }

  private owned(owner: number, id: string): Session | null {
    const s = this.sessions.get(id);
    return s && s.owner === owner ? s : null;
  }

  private info(s: Session): SessionInfo {
    return { id: s.id, preset: s.preset, title: s.title, cwd: s.cwd, pid: s.pid, owner: s.owner };
  }

  private terminate(s: Session): void {
    if (s.killTimer !== null) return; // already on its way out
    this.signal(s, 'SIGHUP');
    s.killTimer = setTimeout(() => this.signal(s, 'SIGKILL'), this.graceMs);
  }

  private signal(s: Session, sig: 'SIGHUP' | 'SIGKILL'): void {
    try {
      this.deps.signalGroup(s.pid, sig);
    } catch {
      // the group is already gone
    }
    try {
      s.pty.kill(sig);
    } catch {
      // the process is already gone
    }
  }

  private handleExit(id: string, info: ExitInfo): void {
    const s = this.sessions.get(id);
    if (!s) return;
    this.out.flush(id); // the last output lands before the exit notice
    if (s.killTimer !== null) clearTimeout(s.killTimer);
    for (const d of s.subs) d.dispose();
    this.sessions.delete(id);
    this.deps.onExit(s.owner, id, info);
    if (this.sessions.size === 0) for (const w of [...this.drainWaiters]) w();
  }
}
