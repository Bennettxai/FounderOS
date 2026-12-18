/**
 * One short command for read-only git or the Paradev CLI. Spawned
 * without a shell (arguments are never interpreted), with exactly the
 * environment given, a timeout and a cap on how much output is kept. It never
 * rejects: a missing program, a non-zero exit, a timeout and too much output
 * all come back as a result the caller turns into an honest state.
 *
 * The command runs as its own process group so the timeout stops whatever it
 * started too (git may run a pager-less helper, the CLI a node process).
 */
import { spawn as nodeSpawn } from 'node:child_process';

export type ExecOptions = {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  /** Bytes of stdout to keep. More than this stops the command (`overflow`). */
  maxBytes: number;
  /** Written to stdin, which is otherwise closed. */
  input?: string;
};

export type ExecResult = {
  /** The exit code, or null when the command was killed or never started. */
  code: number | null;
  stdout: Buffer;
  /** The last few thousand characters of stderr. */
  stderr: string;
  timedOut: boolean;
  /** stdout reached `maxBytes`; the command was stopped and the first bytes kept. */
  overflow: boolean;
  /** Why the command could not start (ENOENT, EACCES), else null. */
  error: string | null;
};

export type Exec = (file: string, args: readonly string[], opts: ExecOptions) => Promise<ExecResult>;

const STDERR_TAIL = 4000;
/** After a kill, how long to wait for the pipes to close before answering anyway. */
const AFTER_KILL_MS = 500;

export type ExecDeps = {
  spawn: typeof nodeSpawn;
  /** Signal a whole process group (the command is its leader). */
  killGroup: (pid: number) => void;
};

const realDeps: ExecDeps = {
  spawn: nodeSpawn,
  killGroup: (pid) => process.kill(-pid, 'SIGKILL'),
};

export function createExec(deps: ExecDeps = realDeps): Exec {
  return (file, args, opts) =>
    new Promise<ExecResult>((resolve) => {
      const chunks: Buffer[] = [];
      let kept = 0;
      let stderr = '';
      let timedOut = false;
      let overflow = false;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let afterKill: ReturnType<typeof setTimeout> | null = null;

      const finish = (code: number | null, error: string | null) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (afterKill !== null) clearTimeout(afterKill);
        resolve({
          code: timedOut || overflow ? null : code,
          stdout: Buffer.concat(chunks, kept),
          stderr,
          timedOut,
          overflow,
          error,
        });
      };

      let child: ReturnType<typeof nodeSpawn>;
      try {
        child = deps.spawn(file, [...args], {
          cwd: opts.cwd,
          env: opts.env,
          stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
          detached: true,
          shell: false,
        });
      } catch (err) {
        finish(null, err instanceof Error ? err.message : String(err));
        return;
      }

      const stop = () => {
        if (child.pid !== undefined) {
          try {
            deps.killGroup(child.pid);
          } catch {
            // already gone
          }
        }
        // A pipe held open by something that left the group must not hang the answer.
        afterKill ??= setTimeout(() => finish(null, null), AFTER_KILL_MS);
      };

      timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, opts.timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        if (overflow) return;
        const room = opts.maxBytes - kept;
        if (chunk.length >= room) {
          chunks.push(chunk.subarray(0, room));
          kept += room;
          overflow = true;
          stop();
          return;
        }
        chunks.push(chunk);
        kept += chunk.length;
      });
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-STDERR_TAIL);
      });

      if (opts.input !== undefined && child.stdin) {
        child.stdin.on('error', () => {
          // the command exited without reading it
        });
        child.stdin.end(opts.input);
      }

      child.on('error', (err) => finish(null, err.message));
      // 'close' fires once stdout and stderr are drained, so nothing is lost.
      child.on('close', (code) => finish(code, null));
    });
}
