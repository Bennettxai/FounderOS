/**
 * The PTY core (FounderOS 2.1, W13-10; 2.2, T-12). What `fos:local-pty:*`
 * (terminal/local-pty.ts) drives: spawn a PTY with options main decided,
 * address it by id, write, resize and kill it.
 *
 * FounderOS 2.2 (D46, T-12): one terminal engine. Main spawns no PTY and
 * never loads node-pty; only the PTY daemon (src/main/pty-daemon) does.
 * The app's core is the daemon-backed one (terminals/local-core.ts),
 * installed at startup with installPtyCore. createPtyCore stays for tests,
 * with a fake spawner.
 *
 * Output is never logged here, and neither is input.
 */

export interface PtySpawnOptions {
  // The binary the PTY runs directly (no `sh -c`): the login shell main picked.
  program: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env: Record<string, string>;
  onData: (data: string) => void;
  onExit: (exitCode: number) => void;
}

export type PtySpawnResult = { ok: true; id: string } | { ok: false; error: string };

// The part of a PTY process the test core needs (tests pass a fake).
export interface PtyProcessLike {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(cb: (data: string) => void): unknown;
  onExit(cb: (e: { exitCode: number }) => void): unknown;
}
export type PtySpawner = (shell: string, args: string[], o: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }) => PtyProcessLike;

export interface PtyCore {
  available(): { available: true } | { available: false; reason: string };
  spawn(o: PtySpawnOptions): PtySpawnResult | Promise<PtySpawnResult>;
  write(id: string, data: string): boolean;
  resize(id: string, cols: number, rows: number): boolean;
  kill(id: string): boolean;
  has(id: string): boolean;
  killAll(): void | Promise<void>;
}

/** A core over an injected spawner (tests). */
export function createPtyCore(spawner: () => PtySpawner | null): PtyCore {
  const procs = new Map<string, PtyProcessLike>();
  const UNAVAILABLE = "No PTY spawner is available.";
  return {
    available() {
      return spawner() ? { available: true } : { available: false, reason: UNAVAILABLE };
    },
    spawn(o) {
      const spawn = spawner();
      if (!spawn) return { ok: false, error: UNAVAILABLE };
      let proc: PtyProcessLike;
      try {
        proc = spawn(o.program, o.args, { name: "xterm-256color", cols: o.cols, rows: o.rows, cwd: o.cwd, env: o.env });
      } catch (error) {
        return { ok: false, error: `The shell did not start: ${String((error as Error)?.message ?? error)}` };
      }
      const id = crypto.randomUUID();
      procs.set(id, proc);
      proc.onData((data) => o.onData(data));
      proc.onExit(({ exitCode }) => {
        procs.delete(id);
        o.onExit(exitCode);
      });
      return { ok: true, id };
    },
    write(id, data) {
      const p = procs.get(id);
      if (!p) return false;
      p.write(data);
      return true;
    },
    resize(id, cols, rows) {
      const p = procs.get(id);
      if (!p) return false;
      try {
        p.resize(cols, rows);
      } catch {
        /* resize can race with exit */
      }
      return true;
    },
    kill(id) {
      const p = procs.get(id);
      if (!p) return false;
      procs.delete(id);
      try {
        p.kill();
      } catch {
        /* already gone */
      }
      return true;
    },
    has(id) {
      return procs.has(id);
    },
    killAll() {
      for (const [id, p] of procs) {
        procs.delete(id);
        try {
          p.kill();
        } catch {
          /* ignore */
        }
      }
    },
  };
}

const NOT_READY: PtyCore = {
  available: () => ({ available: false, reason: "The terminal service isn't set up yet." }),
  spawn: () => ({ ok: false, error: "The terminal service isn't set up yet." }),
  write: () => false,
  resize: () => false,
  kill: () => false,
  has: () => false,
  killAll: () => undefined,
};

let installed: PtyCore = NOT_READY;

/** Main installs the daemon-backed core at startup (terminals/setup.ts). */
export function installPtyCore(core: PtyCore): void {
  installed = core;
}

// The app's one PTY core: a delegate to the installed one.
export const ptyCore: PtyCore = {
  available: () => installed.available(),
  spawn: (o) => installed.spawn(o),
  write: (id, d) => installed.write(id, d),
  resize: (id, c, r) => installed.resize(id, c, r),
  kill: (id) => installed.kill(id),
  has: (id) => installed.has(id),
  killAll: () => installed.killAll(),
};

// End every This Mac PTY (app quit). Terminals sessions keep running.
export async function killAllTerminals(): Promise<void> {
  await ptyCore.killAll();
}
