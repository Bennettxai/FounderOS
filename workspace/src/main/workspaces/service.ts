/**
 * The workspace data layer, as one object main hands to the IPC handlers. It
 * owns the two pieces of state the safety rules hang on:
 *
 * - the known roots: Home, the repo, and every workspace folder a list has
 *   handed out. Every call that names a root goes through `resolveRoot` first;
 *   a root that is not in the set is refused before anything runs. The set
 *   only grows while the app runs, so a terminal or a diff that is open in a
 *   workspace keeps working after Paradev stops listing it.
 * - Paradev's latest local workspace IDs and paths. Remote folders are never
 *   registered here. The CLI bridge runs in Home and targets an explicit host.
 *
 * Only closeTerminal ends a session. No method rejects; a failure is
 * `{ ok: false, error }`.
 */
import type {
  ActionResult,
  FileReadResult,
  FilesListResult,
  GitChangesResult,
  GitDiffResult,
  GitScope,
  GitSummaryResult,
  HostsResult,
  LocalTerminalRef,
  LocalTerminalsResult,
  ProjectAvatarsResult,
  RemoteCreate,
  RemoteCreateResult,
  RemoteResult,
  WorkspacesResult,
} from '../../shared/workspace-data';
import type { Exec } from '../exec';
import { listDirectory } from '../files/list';
import { readFileText } from '../files/read';
import { gitChanges } from '../git/changes';
import { gitDiff } from '../git/diff';
import { createGit, type Git } from '../git/run';
import { gitSummary } from '../git/summary';
import { listHosts, listWorkspaces, type Tools } from './list';
import { createProjectAvatars } from './avatars';
import { paradevUrl } from './paradev';
import { KnownRoots, resolveRoot } from './roots';
import type { CreateRequest } from '../pty/manager';
import { attachTerminal, closeTerminal, createRemote, listSessions, listTerminals } from './terminals';

export type WorkspaceDataDeps = {
  exec: Exec;
  home: string;
  /** The configured FounderOS checkout, whether or not it is there. */
  repoPath: string;
  /** git, the Paradev CLI and the environment to run them in. */
  tools: () => Promise<Tools>;
  isDir: (p: string) => boolean;
  /** Show a folder in Finder. */
  reveal: (folder: string) => void;
  /** Hand a link to the OS. Rejects when nothing opens it. */
  openUrl: (url: string) => Promise<void>;
};

export type TerminalRoot = { ok: true; cwd: string; attach?: CreateRequest['attach'] } | { ok: false; error: string };

export type WorkspaceData = {
  list(): Promise<WorkspacesResult>;
  avatars(hostId?: string): Promise<ProjectAvatarsResult>;
  hosts(): Promise<HostsResult>;
  remote(hostId: string): Promise<RemoteResult>;
  createRemote(input: RemoteCreate): Promise<RemoteCreateResult>;
  remoteTerminalRoot(ref: LocalTerminalRef): Promise<TerminalRoot>;
  terminals(): Promise<LocalTerminalsResult>;
  closeTerminal(ref: LocalTerminalRef): Promise<ActionResult>;
  reveal(root: unknown): Promise<ActionResult>;
  openInParadev(id: unknown): Promise<ActionResult>;
  gitSummary(root: unknown): Promise<GitSummaryResult>;
  gitChanges(root: unknown, scope: GitScope): Promise<GitChangesResult>;
  gitDiff(root: unknown, path: unknown, scope: GitScope): Promise<GitDiffResult>;
  filesList(root: unknown, dir: unknown): Promise<FilesListResult>;
  filesRead(root: unknown, path: unknown): Promise<FileReadResult>;
  /** The folder a terminal may start in: a known root that is there. */
  terminalRoot(root: unknown, attach?: LocalTerminalRef): Promise<TerminalRoot>;
  /** The roots handed out so far. */
  knownRoots(): string[];
};

type Failure = { ok: false; error: string };
const failure = (err: unknown): Failure => ({ ok: false, error: err instanceof Error ? err.message : String(err) });

export function createWorkspaceData(deps: WorkspaceDataDeps): WorkspaceData {
  const roots = new KnownRoots();
  const avatars = createProjectAvatars(deps);
  roots.add(deps.home);
  roots.add(deps.repoPath);
  let paradevRoots = new Map<string, string>();

  // Stacked views can attach together. Only simultaneous, identical metadata reads share a process.
  const pending = new Map<string, ReturnType<Exec>>();
  const bridgeExec: Exec = (file, args, options) => {
    if (!['hosts', 'status', 'ws', 'snapshot'].includes(args[0] ?? '')) return deps.exec(file, args, options);
    const key = JSON.stringify([file, ...args]);
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    const read = deps.exec(file, args, options).finally(() => pending.delete(key));
    pending.set(key, read);
    return read;
  };

  async function withTools<T>(run: (tools: Tools) => Promise<T>): Promise<T | Failure> {
    try {
      return await run(await deps.tools());
    } catch (err) {
      return failure(err);
    }
  }

  /** Run `fn` in a known root with read-only git there; anything thrown becomes a failure. */
  async function inRoot<T>(root: unknown, fn: (realRoot: string, git: () => Promise<Git>) => Promise<T>): Promise<T | Failure> {
    try {
      const where = await resolveRoot(roots, root);
      if (!where.ok) return where;
      const git = async () => {
        const tools = await deps.tools();
        return createGit({ exec: deps.exec, binary: tools.git, env: tools.env, cwd: where.realRoot });
      };
      return await fn(where.realRoot, git);
    } catch (err) {
      return failure(err);
    }
  }

  return {
    async list() {
      const result = await listWorkspaces(deps);
      if (!result.ok) return result;
      avatars.register(undefined, result.projects, result.source);
      const listed = [...result.builtins, ...result.projects.flatMap((p) => p.workspaces)];
      for (const w of listed) roots.add(w.path);
      paradevRoots = new Map(result.source === 'paradev' ? result.projects.flatMap((p) => p.workspaces.map((w) => [w.id, w.path] as const)) : []);
      return result;
    },

    avatars: avatars.read,
    hosts: () => withTools(tools => listHosts(deps, tools)),
    terminals: () => withTools(tools => listTerminals(deps, tools)),
    createRemote: input => withTools(tools => createRemote(deps, tools, input)),

    async remote(hostId) {
      if (!hostId) return { ok: false, error: 'Select a remote device.' };
      const result = await withTools(tools => listSessions(deps, tools, hostId));
      if (result.ok) avatars.register(hostId, result.projects, 'paradev');
      return result;
    },

    async remoteTerminalRoot(ref) {
      if (!ref.hostId) return { ok: false, error: 'Select a remote device.' };
      return withTools(tools => attachTerminal({ ...deps, exec: bridgeExec }, tools, ref, deps.home));
    },

    async closeTerminal(ref) {
      if (ref.hostId !== undefined) return withTools(tools => closeTerminal(deps, tools, ref, deps.home));
      try {
        const where = await resolveRoot(roots, paradevRoots.get(ref.workspaceId));
        if (!where.ok) return where;
        return await closeTerminal(deps, await deps.tools(), ref, where.root);
      } catch (err) {
        return failure(err);
      }
    },

    async reveal(root) {
      try {
        const where = await resolveRoot(roots, root);
        if (!where.ok) return where;
        deps.reveal(where.root);
        return { ok: true };
      } catch (err) {
        return failure(err);
      }
    },

    async openInParadev(id) {
      if (typeof id !== 'string' || !paradevRoots.has(id)) {
        return { ok: false, error: 'That is not a workspace Paradev listed.' };
      }
      try {
        await deps.openUrl(paradevUrl(id));
        return { ok: true };
      } catch (err) {
        return failure(err);
      }
    },

    gitSummary: (root) => inRoot(root, async (realRoot, git) => gitSummary(await git(), realRoot)),
    gitChanges: (root, scope) => inRoot(root, async (realRoot, git) => gitChanges(await git(), realRoot, scope)),
    gitDiff: (root, rel, scope) => inRoot(root, async (realRoot, git) => gitDiff(await git(), realRoot, rel, scope)),

    filesList: (root, dir) =>
      inRoot(root, async (realRoot, git) => {
        // The ignore flags are extra: without git the folder still lists.
        const optional = await git().catch(() => null);
        return listDirectory(realRoot, dir, optional);
      }),
    filesRead: (root, rel) => inRoot(root, (realRoot) => readFileText(realRoot, rel)),

    async terminalRoot(root, attach) {
      try {
        if (attach?.hostId !== undefined) return { ok: false, error: 'A remote terminal cannot use a local folder.' };
        const where = await resolveRoot(roots, root);
        if (!where.ok) return where;
        if (!attach) return { ok: true, cwd: where.root };
        if (paradevRoots.get(attach.workspaceId) !== where.root) return { ok: false, error: 'That terminal belongs to a different workspace.' };
        return await attachTerminal(deps, await deps.tools(), attach, where.root);
      } catch (err) {
        return failure(err);
      }
    },

    knownRoots: () => roots.list(),
  };
}
