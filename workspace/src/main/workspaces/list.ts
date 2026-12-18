/**
 * The list of folders the TERMINAL tab can work in.
 *
 * Your workspaces come from the read-only Paradev CLI command
 * `ws list --local --json`. When the CLI is missing,
 * fails or prints nothing usable, the worktrees of the configured repo stand
 * in, and the result says which source answered and why the first did not.
 * Home and the FounderOS repo are always listed.
 */
import path from 'node:path';
import { z } from 'zod';
import { HostIdSchema, type HostsResult, type Workspace, type WorkspaceProject, type WorkspacesResult } from '../../shared/workspace-data';
import type { Exec, ExecResult } from '../exec';
import { createGit, gitComplaint, gitFailure } from '../git/run';
import { candidateDirs, findBinary } from '../shell-path';
import { findParadev, groupProjects, PARADEV_LIST_ARGS, paradevDirs, parseParadevList, readJson } from './paradev';
import { parseWorktreeList, WORKTREE_LIST_ARGS, worktreeRows } from './worktrees';

export const PARADEV_TIMEOUT_MS = 8000;
const PARADEV_MAX_BYTES = 8 * 1024 * 1024;

/** The programs the data layer runs, and the environment they run in. */
export type Tools = {
  env: Record<string, string>;
  /** Absolute when found, else plain `git` for the PATH to resolve. */
  git: string;
  paradev: string | null;
  /** Where the Paradev CLI was looked for. */
  searched: string[];
};

/**
 * An app opened from Finder has a bare PATH, so the login shell's PATH (asked
 * once, like the chat does for claude) is used both to find the programs and
 * to run them.
 */
export function locateTools(opts: {
  pathValue: string | null;
  baseEnv: Record<string, string>;
  home: string;
  isExecutable: (p: string) => boolean;
}): Tools {
  const pathValue = opts.pathValue ?? opts.baseEnv.PATH ?? '';
  const searched = paradevDirs(pathValue, opts.home);
  return {
    env: { ...opts.baseEnv, PATH: pathValue },
    git: findBinary('git', candidateDirs(pathValue, opts.home), opts.isExecutable) ?? 'git',
    paradev: findParadev(searched, opts.isExecutable),
    searched,
  };
}

export type ListDeps = {
  exec: Exec;
  home: string;
  /** The configured FounderOS checkout (FOUNDEROS_REPO or the default), whether or not it is there. */
  repoPath: string;
  tools: () => Promise<Tools>;
  isDir: (p: string) => boolean;
};

export const BUILTIN_PROJECT = 'Built in';

export function builtinWorkspaces(deps: Pick<ListDeps, 'home' | 'repoPath' | 'isDir'>): Workspace[] {
  const builtin = (id: string, name: string, where: string): Workspace => ({
    id,
    name,
    projectId: null,
    projectName: BUILTIN_PROJECT,
    branch: null,
    path: where,
    type: 'builtin',
    exists: deps.isDir(where),
    lastActivityAt: null,
  });
  return [builtin('home', 'Home', deps.home), builtin('repo', 'FounderOS', deps.repoPath)];
}

type Answer = { ok: true; projects: WorkspaceProject[]; archivedIds?: Set<string> } | { ok: false; error: string };

const lastLine = (text: string) => text.trim().split('\n').at(-1)?.trim() ?? '';

export async function runParadev(deps: ListDeps, tools: Tools, args: readonly string[]): Promise<
  { ok: true; stdout: string } | { ok: false; error: string }
> {
  if (!tools.paradev) {
    return {
      ok: false,
      error: `The Paradev CLI was not found (looked for paradev and superset in ${tools.searched.length} folders).`,
    };
  }
  const r: ExecResult = await deps.exec(tools.paradev, args, {
    cwd: deps.home,
    env: tools.env,
    timeoutMs: PARADEV_TIMEOUT_MS,
    maxBytes: PARADEV_MAX_BYTES,
  });
  const cli = path.basename(tools.paradev);
  const command = args.slice(0, 2).filter((arg) => !arg.startsWith('-')).join(' ');
  if (r.error !== null) return { ok: false, error: `${cli} could not start (${r.error}).` };
  if (r.timedOut) return { ok: false, error: `${cli} ${command} did not answer in ${PARADEV_TIMEOUT_MS / 1000} s.` };
  if (r.overflow) return { ok: false, error: `${cli} ${command} printed more than this app reads.` };
  if (r.code !== 0) {
    const said = lastLine(r.stderr);
    return { ok: false, error: `${cli} ${command} exited with code ${r.code}${said ? `: ${said}` : ''}.` };
  }
  return { ok: true, stdout: r.stdout.toString('utf8') };
}

const hostList = z.array(z.object({ id: HostIdSchema, name: z.string().trim().min(1), online: z.enum(['yes', 'no']) }));

export async function listHosts(deps: ListDeps, tools: Tools): Promise<HostsResult> {
  const [list, status] = await Promise.all([
    runParadev(deps, tools, ['hosts', 'list', '--json']),
    runParadev(deps, tools, ['status', '--json']),
  ]);
  if (!list.ok) return list;
  if (!status.ok) return status;
  const rows = hostList.safeParse(readJson(list.stdout));
  // The standalone CLI daemon can be stale while the desktop app serves the same host.
  const local = z.object({ hostId: HostIdSchema }).safeParse(readJson(status.stdout));
  if (!rows.success || !local.success) return { ok: false, error: 'Could not read the Paradev device list.' };
  const ids = new Set(rows.data.map(row => row.id));
  if (ids.size !== rows.data.length || !ids.has(local.data.hostId)) {
    return { ok: false, error: 'Could not identify this Mac in the Paradev device list.' };
  }
  const hosts = rows.data.map(({ id, name, online }) => {
    const isLocal = id === local.data.hostId;
    return { id, name, local: isLocal, online: isLocal || online === 'yes' };
  });
  return { ok: true, hosts };
}

export async function checkRemote(deps: ListDeps, tools: Tools, hostId: string) {
  const result = await listHosts(deps, tools);
  if (!result.ok) return result;
  const host = result.hosts.find(h => h.id === hostId);
  if (!host || host.local || !host.online) {
    return { ok: false as const, error: 'This device is unavailable. Refresh the Paradev device list.' };
  }
  return { ok: true as const };
}

export async function fromParadev(deps: ListDeps, tools: Tools, hostId?: string): Promise<Answer> {
  const args = hostId === undefined ? PARADEV_LIST_ARGS : ['ws', 'list', '--host', hostId, '--json'];
  const r = await runParadev(deps, tools, args);
  if (!r.ok) return r;
  const cli = path.basename(tools.paradev ?? 'paradev');
  const parsed = parseParadevList(r.stdout, deps.home, hostId);
  if (!parsed.ok) return { ok: false, error: `${cli} ws list: ${parsed.error}.` };
  if (parsed.rows.length === 0 && parsed.dropped.invalid > 0) {
    return { ok: false, error: `${cli} ws list: none of the ${parsed.total} rows it printed could be read.` };
  }
  // Remote rows are already checked using the other device's worktreeExists.
  return { ok: true, archivedIds: parsed.archivedIds, projects: groupProjects(parsed.rows, hostId === undefined ? deps.isDir : () => true) };
}

async function fromWorktrees(deps: ListDeps, tools: Tools): Promise<Answer> {
  if (!deps.isDir(deps.repoPath)) {
    return { ok: false, error: `The FounderOS repo is not at ${deps.repoPath}.` };
  }
  const git = createGit({ exec: deps.exec, binary: tools.git, env: tools.env, cwd: deps.repoPath });
  const r = await git(WORKTREE_LIST_ARGS);
  const failed = gitFailure(r, 'worktree list');
  if (failed) return { ok: false, error: `${failed}.` };
  if (r.code !== 0) return { ok: false, error: `git worktree list: ${gitComplaint(r)}.` };
  const rows = worktreeRows(parseWorktreeList(r.stdout.toString('utf8')), deps.repoPath);
  return { ok: true, projects: groupProjects(rows, deps.isDir) };
}

export async function listWorkspaces(deps: ListDeps): Promise<WorkspacesResult> {
  const started = Date.now();
  const done = (
    source: 'paradev' | 'git-worktree' | 'none',
    projects: WorkspaceProject[],
    paradevError: string | null,
    worktreeError: string | null,
  ): WorkspacesResult => ({
    ok: true,
    source,
    paradevError,
    worktreeError,
    builtins: builtinWorkspaces(deps),
    projects,
    fetchedAt: new Date(started).toISOString(),
    ms: Date.now() - started,
  });

  try {
    const tools = await deps.tools();
    const paradev = await fromParadev(deps, tools);
    if (paradev.ok) return done('paradev', paradev.projects, null, null);
    const worktrees = await fromWorktrees(deps, tools);
    if (worktrees.ok) return done('git-worktree', worktrees.projects, paradev.error, null);
    return done('none', [], paradev.error, worktrees.error);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
