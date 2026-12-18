/**
 * How this app runs git: read-only, in one folder, with a timeout.
 *
 * - Only the subcommands in GIT_READ_COMMANDS, checked before anything is
 *   spawned. None of them writes, takes a lock, runs a hook or talks to a
 *   remote. `git status` is left out on purpose: it refreshes the index and
 *   can run the fsmonitor hook; diff and ls-files answer the same questions.
 * - `GIT_OPTIONAL_LOCKS=0`, so a read never rewrites the index under an agent
 *   that is working in the same folder.
 * - Hooks and the fsmonitor are switched off by config for the call, as a
 *   second lock on the same door.
 * - File names are passed literally (`GIT_LITERAL_PATHSPECS`), never as
 *   patterns, and printed unquoted.
 */
import type { Exec, ExecResult } from '../exec';

export const GIT_READ_COMMANDS = [
  'rev-parse',
  'symbolic-ref',
  'for-each-ref',
  'merge-base',
  'diff',
  'ls-files',
  'cat-file',
  'check-ignore',
  'config',
  'worktree',
] as const;

export const GIT_TIMEOUT_MS = 8000;
/**
 * For the commands that read the working tree (a diff against it, the scan
 * for untracked files). Because no lock is taken the index is never
 * refreshed, so git may have to read tracked files again to compare them. The
 * first such read of a worktree has been measured at about 8 s on this Mac
 * (later ones at a few ms), which is why 8 s is not enough here.
 */
export const GIT_WORKTREE_TIMEOUT_MS = 20_000;
export const GIT_MAX_BYTES = 32 * 1024 * 1024;

const GIT_FLAGS = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.quotepath=false',
  '--no-pager',
] as const;

/** The environment for git: the given one without any inherited GIT_* setting, plus this app's own. */
export function gitEnv(base: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (!key.startsWith('GIT_')) env[key] = value;
  }
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_LITERAL_PATHSPECS = '1';
  env.GIT_PAGER = 'cat';
  // git's own messages in English: "not a git repository" is read by summary.ts.
  env.LC_ALL = 'C';
  return env;
}

const SYMBOLIC_REF_FLAGS = new Set(['--quiet', '-q', '--short']);

function assertReadOnly(args: readonly string[]): void {
  const refuse = () => {
    throw new Error(`git ${args.slice(0, 2).join(' ')}: this app only runs read-only git commands`);
  };
  const command = args[0];
  if (command === undefined || !(GIT_READ_COMMANDS as readonly string[]).includes(command)) refuse();
  // Commands that can also write: only their reading forms.
  if (command === 'config' &&
    (args.length !== 4 || args[1] !== '--local' || args[2] !== '--get' || args[3] !== 'remote.origin.url')) refuse();
  if (command === 'worktree' && args[1] !== 'list') refuse();
  if (command === 'symbolic-ref') {
    const rest = args.slice(1);
    const names = rest.filter((a) => !a.startsWith('-'));
    if (names.length !== 1 || rest.some((a) => a.startsWith('-') && !SYMBOLIC_REF_FLAGS.has(a))) refuse();
  }
  if (command === 'diff') {
    const end = args.indexOf('--');
    const flags = end < 0 ? args : args.slice(0, end);
    if (flags.some((a) => a.startsWith('--output'))) refuse();
  }
}

export type GitCallOptions = { timeoutMs?: number; maxBytes?: number; input?: string };
export type Git = (args: readonly string[], opts?: GitCallOptions) => Promise<ExecResult>;

export function createGit(deps: { exec: Exec; binary: string; env: Record<string, string>; cwd: string }): Git {
  const env = gitEnv(deps.env);
  // check-ignore takes plain paths only and dies on the literal-pathspec setting.
  const { GIT_LITERAL_PATHSPECS: _literal, ...plainEnv } = env;
  return async (args, opts = {}) => {
    assertReadOnly(args);
    return deps.exec(deps.binary, [...GIT_FLAGS, ...args], {
      cwd: deps.cwd,
      env: args[0] === 'check-ignore' ? plainEnv : env,
      timeoutMs: opts.timeoutMs ?? GIT_TIMEOUT_MS,
      maxBytes: opts.maxBytes ?? GIT_MAX_BYTES,
      ...(opts.input !== undefined ? { input: opts.input } : {}),
    });
  };
}

/** Why a git call did not answer, as a sentence. Null when it ran and exited (whatever the code). */
export function gitFailure(r: ExecResult, what: string): string | null {
  if (r.error !== null) return `git could not start (${r.error})`;
  if (r.timedOut) return `git ${what} did not answer in time`;
  if (r.overflow) return `git ${what} printed more than this app reads`;
  return null;
}

/** The last line git wrote to stderr, without its "fatal: " prefix. */
export function gitComplaint(r: ExecResult): string {
  const line = r.stderr.trim().split('\n').at(-1) ?? '';
  return line.replace(/^(fatal|error): /, '') || `git exited with ${r.code}`;
}
