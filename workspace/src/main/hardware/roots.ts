import type { WorkspaceRoot } from './sample';

type Workspace = { id: string; name: string; projectName: string; path: string };
type Session = { pid: number; workspaceId: string };
type Sources = {
  list(): Promise<Workspace[]>;
  sessions(): Promise<Session[]>;
  terminals(): { pid: number; cwd: string; title: string }[];
  now?(): number;
};

/** Session IDs disambiguate shared checkouts. Only match by folder if it names exactly one workspace. */
export function workloadRoots(sources: Sources) {
  const now = sources.now ?? Date.now;
  let workspaces: Workspace[] = [], sessions: Session[] = [];
  let refreshList = 0, refreshSessions = 0;
  return async () => {
    const at = now();
    if (at >= refreshSessions) {
      [workspaces, sessions] = await Promise.all([
        at >= refreshList ? sources.list().catch(() => []) : workspaces,
        sources.sessions().catch(() => []),
      ]);
      if (at >= refreshList) refreshList = at + 30_000;
      refreshSessions = at + 10_000;
    }
    const roots = new Map<number, WorkspaceRoot>();
    const label = (w: Workspace) => ({ name: w.name, project: w.projectName });
    for (const { pid, workspaceId } of sessions) {
      const w = workspaces.find(w => w.id === workspaceId);
      if (w) roots.set(pid, label(w));
    }
    for (const { pid, cwd, title } of sources.terminals()) {
      const matches = workspaces.filter(w => w.path === cwd);
      roots.set(pid, matches.length === 1 ? label(matches[0]!) : { name: title });
    }
    return roots;
  };
}
