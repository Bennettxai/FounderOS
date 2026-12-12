import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Terminal as XTerm } from '@xterm/xterm';
import { Columns2, Copy, EllipsisVertical, LayoutGrid, Plus, Rows2, SquareTerminal } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { useLocalOperator } from '@/lib/launch';
import { SetupLink } from '@/modules/connections/setup-link';
import { computersQuery } from '@/modules/compute/api';
import {
  createCloudSession,
  endCloudSession,
  goSessionsQuery,
  loadLayout,
  moveToCloud,
  onStreamStatus,
  projectsQuery,
  removeProject,
  saveLayout,
  terminalsKeys,
  TermApiError,
  workspacesQuery,
  type TermProject,
  type TermWorkspace as GoWorkspace,
} from '../api';
import { CloudPane } from '../cloud-pane';
import { MoveToCloudDialog, PullToLocalDialog, type MoveState } from '../move-dialogs';
import { ScriptedPane } from '../scripted-pane';
import { SetupSheet } from '../setup-sheet';
import { ImportSheet } from '../import/import-sheet';
import { IMPORT_COPY, type ImportBlocked } from '../import/model';
import { Board, useStatusColumns, type BoardCard, type StatusEvent } from '../board/board';
import { STATUS_DOT, STATUS_LABEL, TERM_COPY, termBridge, type FosTerm, type TermPresetInfo, type TermSessionInfo, type TermStatus } from '../bridge';
import { copyContext } from '../copy-context';
import { TerminalPane } from '../pane';
import {
  addTab,
  closePane,
  closeTab,
  cyclePane,
  emptyWorkspace,
  LayoutLimitError,
  newId,
  renameTab,
  reorderTab,
  resizeSplit,
  setActivePane,
  setActiveTab,
  splitPane,
  validateWorkspace,
  type TermWorkspace,
} from '../panes/core/layout';
import { termKeyIntent } from './keys';
import { PaneTree } from './pane-tree';
import { registerTerminalRenderers } from '../window/terminal-window';

/** "Remove from Terminals" on a project: Go archives its row; nothing on disk changes. */
const REMOVE_PROJECT_COPY = {
  item: 'Remove from Terminals',
  title: (name: string) => `Remove ${name} from Terminals?`,
  description: 'It leaves this list, with its workspaces. Nothing on disk changes: the folder, its branches and its worktrees stay where they are, and terminals already open keep running.',
  action: 'Remove from Terminals',
  done: (name: string) => `${name} is no longer in Terminals. Nothing on disk changed.`,
} as const;

/** The demo workspace's header line (T-48). */
const DEMO_COPY = 'This is the demo workspace: its terminal is scripted, and nothing runs on this Mac.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Local sessions from the bridge, refreshed on every exit and status change. */
function useLocalSessions(term: FosTerm | null): { sessions: TermSessionInfo[]; refresh: () => void } {
  const [sessions, setSessions] = React.useState<TermSessionInfo[]>([]);
  const refresh = React.useCallback(() => {
    if (!term) return;
    void term.list().then(setSessions, () => setSessions([]));
  }, [term]);
  React.useEffect(() => {
    if (!term) return;
    refresh();
    const offs = [term.onExit(() => refresh()), term.onStatus(() => refresh())];
    return () => offs.forEach((o) => o());
  }, [term, refresh]);
  return { sessions, refresh };
}

/** A workspace's layout: from the server when it has one, saved back as it changes. */
function useLayout(workspaceId: string | undefined): [TermWorkspace, React.Dispatch<React.SetStateAction<TermWorkspace>>] {
  const [state, setState] = React.useState<TermWorkspace>(emptyWorkspace);
  const loaded = React.useRef(false);
  // The route keys the page by workspace, so a new workspace starts empty.
  React.useEffect(() => {
    loaded.current = false;
    if (!workspaceId || !UUID.test(workspaceId)) {
      loaded.current = true;
      return;
    }
    let live = true;
    void loadLayout(workspaceId).then((raw) => {
      if (!live) return;
      const v = raw ? validateWorkspace(raw) : null;
      if (v?.ok) setState(v.state);
      loaded.current = true;
    });
    return () => {
      live = false;
    };
  }, [workspaceId]);
  React.useEffect(() => {
    if (!loaded.current || !workspaceId || !UUID.test(workspaceId)) return;
    const t = window.setTimeout(() => void saveLayout(workspaceId, state).catch(() => undefined), 600);
    return () => window.clearTimeout(t);
  }, [state, workspaceId]);
  return [state, setState];
}

/** A cloud session the page knows: its computer, its terminal workspace, and lines to type once (Move to cloud). */
type CloudInfo = {
  computerId: string;
  termWorkspaceId: string | null;
  title: string;
  ended: boolean;
  input?: string;
};

/** Where a new terminal opens. */
type Target = { kind: 'local' } | { kind: 'cloud'; computerId: string; name: string };

function resources(r: { cpu_count: number; memory_mb: number; disk_gb: number } | null | undefined): string | null {
  if (!r) return null;
  return `${r.cpu_count} vCPU, ${Math.round(r.memory_mb / 1024)} GB memory, ${r.disk_gb} GB disk`;
}

function age(ms: number): string {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

/** This Mac's registration, asked once per app session (main keeps the id). */
let registering: Promise<unknown> | null = null;

export type TerminalsPageProps = { workspaceId?: string; bridge?: FosTerm | null };

/**
 * The Terminals page (T-16, T-18 to T-20, T §3.5): projects, workspaces and
 * sessions down the left; the header (Local or Cloud, the machine, the
 * starting folder, Resume, Set up, Tools, More); the tab strip; and the body,
 * the pane tree or the board. MIOSA's structure, drawn in Glass with kit
 * tokens only.
 */
export function TerminalsPage({ workspaceId, bridge }: TerminalsPageProps) {
  const term = bridge === undefined ? termBridge() : bridge;
  const op = useLocalOperator();
  const local = term !== null && op.operator;
  // T-48: the demo workspace's terminal is the scripted one; nothing local opens there.
  const demo = op.reason === 'demo_workspace';
  const [where, setWhere] = React.useState<'local' | 'cloud'>('local');
  const showLocal = local && where === 'local';
  const projects = useQuery(projectsQuery);
  const workspaces = useQuery(workspacesQuery);
  // T-37: cloud terminals run on this workspace's running cloud machines (M06).
  const computers = useQuery({ ...computersQuery(), retry: false });
  const cloudMachines = React.useMemo(() => (computers.data?.items ?? []).filter((c) => c.kind !== 'own_machine' && c.status === 'running'), [computers.data]);
  const [machineId, setMachineId] = React.useState<string | null>(null);
  const machine = cloudMachines.find((m) => m.id === machineId) ?? cloudMachines[0] ?? null;
  const goSessions = useQuery(goSessionsQuery);
  const [cloudAdded, setCloudAdded] = React.useState<Record<string, CloudInfo>>({});
  const cloud = React.useMemo(() => {
    const m: Record<string, CloudInfo> = {};
    for (const r of goSessions.data?.rows ?? []) {
      if (r.transport === 'cloud' && r.computer_id)
        m[r.id] = {
          computerId: r.computer_id,
          termWorkspaceId: r.term_workspace_id ?? null,
          title: r.title ?? 'Cloud terminal',
          ended: !!r.ended_at,
        };
    }
    return { ...m, ...cloudAdded };
  }, [goSessions.data, cloudAdded]);
  const addCloud = (id: string, info: CloudInfo) => setCloudAdded((c) => ({ ...c, [id]: info }));
  const [setupOpen, setSetupOpen] = React.useState(false);
  // T-41: "Import from other tools". Operator only, in the app; anywhere else the sheet says where it runs.
  const [importOpen, setImportOpen] = React.useState(false);
  const importBlocked: ImportBlocked | null = !term ? 'browser' : demo ? 'demo' : op.pending ? 'checking' : !op.operator ? 'not_operator' : !term.import ? 'old_app' : null;
  const [moveOpen, setMoveOpen] = React.useState(false);
  const [move, setMove] = React.useState<MoveState>({ step: 'confirm' });
  const [pullOpen, setPullOpen] = React.useState(false);
  const [pullError, setPullError] = React.useState<string | null>(null);
  const [pullWorking, setPullWorking] = React.useState(false);
  const { sessions, refresh } = useLocalSessions(local ? term : null);
  const [layout, setLayout] = useLayout(workspaceId);
  const [view, setView] = React.useState<'panes' | 'board'>('panes');
  const [search, setSearch] = React.useState('');
  const [sort, setSort] = React.useState<'recent' | 'name'>('recent');
  const [presets, setPresets] = React.useState<TermPresetInfo[]>([]);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [quitOpen, setQuitOpen] = React.useState(false);
  const [removing, setRemoving] = React.useState<TermProject | null>(null);
  // S H5: a harness that now resolves to a file this Mac hasn't confirmed.
  const [confirmBin, setConfirmBin] = React.useState<{ preset: TermPresetInfo; realpath: string } | null>(null);
  const xterms = React.useRef(new Map<string, XTerm>());
  const focusedPane = React.useRef<string | null>(null);
  const body = React.useRef<HTMLDivElement>(null);

  const queryClient = useQueryClient();
  // Terminal windows on the canvas need T's renderers in C's registry.
  React.useEffect(() => registerTerminalRenderers(), []);

  const goWs: GoWorkspace | undefined = workspaces.data?.rows.find((w) => w.id === workspaceId);

  // Q-T-8: the first Terminals open, as the operator, registers this Mac
  // (main keeps the machine id and adds it to this page's Terminals
  // requests); then the projects and workspaces can carry this Mac's paths.
  const projectsRefetch = projects.refetch;
  const workspacesRefetch = workspaces.refetch;
  React.useEffect(() => {
    if (!local || !term?.registerMachine) return;
    registering ??= term.registerMachine();
    void registering.then(
      () => {
        void projectsRefetch();
        void workspacesRefetch();
      },
      (e: unknown) => {
        registering = null;
        setNotice(e instanceof Error ? e.message : "This Mac isn't registered for Terminals yet.");
      },
    );
  }, [local, term, projectsRefetch, workspacesRefetch]);

  React.useEffect(() => {
    if (!local || !term) return;
    void term.presets().then(setPresets, () => setPresets([]));
    const off = term.onNotice((e) => setNotice(e.notice));
    return off;
  }, [local, term]);

  const activeTab = layout.tabs.find((t) => t.id === layout.activeTabId) ?? null;
  const act = (fn: (s: TermWorkspace) => TermWorkspace) =>
    setLayout((s) => {
      try {
        return fn(s);
      } catch (e) {
        if (e instanceof LayoutLimitError) setNotice(e.message);
        return s;
      }
    });

  /**
   * A new shell is opened in the daemon first, and only then given a pane,
   * so a pane always attaches to a session it was handed (a re-render or a
   * remount never opens a second shell).
   */
  const inWorkspace = UUID.test(workspaceId ?? '') ? workspaceId : undefined;
  const target: Target | null = where === 'cloud' ? (machine ? { kind: 'cloud', computerId: machine.id, name: machine.name } : null) : showLocal ? { kind: 'local' } : null;
  const openShell = async (at: Target | null = target): Promise<string | null> => {
    if (!at) return null;
    try {
      if (at.kind === 'cloud') {
        // Go's row first: its id is the exec stream's session (and tmux's name).
        const row = await createCloudSession({
          computerId: at.computerId,
          termWorkspaceId: inWorkspace,
          title: `Terminal on ${at.name}`.slice(0, 120),
        });
        addCloud(row.id, {
          computerId: at.computerId,
          termWorkspaceId: inWorkspace ?? null,
          title: row.title ?? 'Cloud terminal',
          ended: false,
        });
        return row.id;
      }
      if (!term) return null;
      // In a terminal workspace on this Mac, the shell starts in its folder.
      const { sessionId } = await term.open({
        cols: 100,
        rows: 30,
        workspaceId: inWorkspace,
        ...(goWs?.path ? { cwd: goWs.path } : {}),
      });
      refresh();
      return sessionId;
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "The terminal didn't open.");
      return null;
    }
  };
  const newTerminal = async () => {
    if (layout.tabs.length >= 32) return setNotice('A workspace can have at most 32 tabs.');
    const id = await openShell();
    if (id) act((s) => addTab(s, { sessionId: id }));
  };
  const split = async (position: 'right' | 'bottom') => {
    const tab = activeTab;
    if (!tab?.activePaneId) return newTerminal();
    if (Object.keys(tab.panes).length >= 16) return setNotice('A tab can have at most 16 panes.');
    const id = await openShell();
    if (id) act((s) => splitPane(s, { tabId: tab.id, paneId: tab.activePaneId!, position, sessionId: id }));
  };
  const closeActivePane = () => {
    if (!activeTab?.activePaneId) return;
    act((s) => closePane(s, { tabId: activeTab.id, paneId: activeTab.activePaneId! }));
  };
  const onCopyContext = async () => {
    const pane = activeTab?.activePaneId;
    const x = pane ? xterms.current.get(pane) : null;
    if (!x) return;
    const ok = await copyContext(x.buffer.active, { folder: goWs?.name ?? activeTab?.titleOverride ?? null, branch: goWs?.branch ?? null });
    setNotice(ok ? TERM_COPY.copied : "Copying didn't work here.");
  };
  const launch = async (p: TermPresetInfo, confirmBinary?: string) => {
    if (!term) return;
    try {
      // In a terminal workspace on this Mac, the agent starts in its folder
      // (Go gives this Mac's operator the path; S's cwd rule checks it).
      const r = await term.launch({ presetId: p.id, workspaceId: UUID.test(workspaceId ?? '') ? workspaceId : undefined, cwd: goWs?.path ?? undefined, ...(confirmBinary ? { confirmBinary } : {}) });
      if ('needsConfirm' in r) {
        setConfirmBin({ preset: p, realpath: r.needsConfirm });
        return;
      }
      act((s) => addTab(s, { sessionId: r.sessionId, title: p.label }));
      refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "That agent didn't start.");
    }
  };
  const resumeActive = async () => {
    const pane = activeTab?.activePaneId ? activeTab.panes[activeTab.activePaneId] : null;
    const sid = pane?.data.sessionId;
    if (!term || !sid) return;
    try {
      const r = await term.resume(sid);
      act((s) => addTab(s, { sessionId: r.sessionId, title: 'Resumed' }));
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "That didn't resume.");
    }
  };

  // The active pane's session: a cloud one (Go's row id) or one in the daemon.
  const activeSid = activeTab?.activePaneId ? (activeTab.panes[activeTab.activePaneId]?.data.sessionId ?? null) : null;
  const activeCloud = activeSid ? (cloud[activeSid] ?? null) : null;
  const activeLocal = activeSid && !activeCloud ? (sessions.find((s) => s.id === activeSid) ?? null) : null;
  const cloudWs = activeCloud?.termWorkspaceId ? (workspaces.data?.rows.find((w) => w.id === activeCloud.termWorkspaceId) ?? null) : null;
  const canMove = !!(local && term?.worktrees && activeLocal && goWs?.branch && activeLocal.workspaceId === goWs.id && machine);
  const canPull = !!(local && term?.worktrees && activeCloud && cloudWs?.branch);

  /**
   * Move to cloud (T-38, §3.10): main counts the workspace's unpushed
   * commits, Go refuses with the exact push line while there are any, and
   * otherwise opens a cloud session on the branch; its pane types the clone
   * and checkout lines once. The local terminal keeps running.
   */
  const doMove = async () => {
    if (!term?.worktrees || !goWs || !activeLocal || !machine) return;
    setMove({ step: 'working' });
    try {
      const pending = await term.worktrees.pending(goWs.id);
      const { rows } = await queryClient.fetchQuery({
        ...goSessionsQuery,
        staleTime: 0,
      });
      const row = rows.find((r) => r.daemon_session_id === activeLocal.id);
      if (!row)
        return setMove({
          step: 'error',
          message: "This terminal isn't recorded on the server yet. Try again in a moment.",
        });
      const r = await moveToCloud(row.id, {
        computerId: machine.id,
        unpushedCommits: pending.unpushedCommits,
        dirtyFiles: pending.changedFiles,
      });
      addCloud(r.cloud_session.id, {
        computerId: machine.id,
        termWorkspaceId: goWs.id,
        title: r.cloud_session.title ?? 'Cloud terminal',
        ended: false,
        input: `${r.commands.join('\n')}\n`,
      });
      act((s) =>
        addTab(s, {
          sessionId: r.cloud_session.id,
          title: `${r.branch} on ${machine.name}`,
        }),
      );
      setMoveOpen(false);
      setWhere('cloud');
      const left = pending.changedFiles ? ` ${pending.changedFiles} uncommitted change${pending.changedFiles === 1 ? '' : 's'} stay on this Mac.` : '';
      setNotice(`Continuing ${r.branch} on ${machine.name}. The terminal here keeps running.${left}`);
      void queryClient.invalidateQueries({ queryKey: terminalsKeys.sessions });
    } catch (e) {
      if (e instanceof TermApiError && e.reason === 'unpushed') {
        const d = (e.detail ?? {}) as { commits?: number; push?: string };
        return setMove({
          step: 'unpushed',
          commits: d.commits ?? 0,
          push: d.push ?? '',
        });
      }
      setMove({
        step: 'error',
        message: e instanceof Error ? e.message : "That didn't move.",
      });
    }
  };

  /** Pull to local (T-38): the cloud workspace's branch, checked out on this Mac, in a new local terminal. */
  const doPull = async (into: 'worktree' | 'checkout') => {
    if (!term?.worktrees || !cloudWs?.branch) return;
    setPullWorking(true);
    setPullError(null);
    try {
      const r = await term.worktrees.pull({
        projectId: cloudWs.project_id,
        branch: cloudWs.branch,
        into,
      });
      if (!r.ok) return setPullError(r.reason);
      const w = r.workspace as GoWorkspace;
      const { sessionId } = await term.open({
        cols: 100,
        rows: 30,
        workspaceId: w.id,
        ...(w.path ? { cwd: w.path } : {}),
      });
      refresh();
      act((s) => addTab(s, { sessionId, title: `${cloudWs.branch} on this Mac` }));
      setPullOpen(false);
      setWhere('local');
      setNotice(`${cloudWs.branch} is checked out on this Mac.`);
      void workspacesRefetch();
    } catch (e) {
      setPullError(e instanceof Error ? e.message : "That didn't pull.");
    } finally {
      setPullWorking(false);
    }
  };

  // The keys, only while a terminal in this page has focus.
  React.useEffect(() => {
    const el = body.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      const inTerminal = !!(e.target as HTMLElement | null)?.closest?.('[data-slot="terminal-pane"]');
      const intent = termKeyIntent(e, inTerminal);
      if (!intent) return;
      e.preventDefault();
      e.stopPropagation();
      if (intent === 'new') void newTerminal();
      else if (intent === 'split-right') void split('right');
      else if (intent === 'split-down') void split('bottom');
      else if (intent === 'close') closeActivePane();
      else if (activeTab) act((s) => cyclePane(s, activeTab.id, intent === 'next' ? 1 : -1));
    };
    el.addEventListener('keydown', onKey, true);
    return () => el.removeEventListener('keydown', onKey, true);
  });

  // Status events move board cards (and nothing else does): the bridge's
  // onStatus, and K7's terminal.status on the workspace stream (T-36), whose
  // session_id is Go's row; its daemon_session_id is the card.
  const subscribe = React.useCallback(
    (cb: (e: StatusEvent) => void) => {
      const offBridge = term && local ? term.onStatus((e) => cb({ id: e.id, status: e.status })) : () => {};
      const offStream = onStreamStatus(queryClient, cb);
      return () => {
        offBridge();
        offStream();
      };
    },
    [term, local, queryClient],
  );
  const visible = React.useMemo(
    () => sessions.filter((s) => !s.exited && (!workspaceId || !UUID.test(workspaceId) || s.workspaceId === workspaceId || s.workspaceId === null)),
    [sessions, workspaceId],
  );
  const cards: BoardCard[] = React.useMemo(
    () => visible.map((s) => ({ id: s.id, title: s.title, where: 'This Mac', harness: presets.find((p) => p.id === s.presetId)?.label ?? null, startedAt: s.startedAt })),
    [visible, presets],
  );
  const initial = React.useCallback((id: string): TermStatus => sessions.find((s) => s.id === id)?.status ?? 'idle', [sessions]);
  const columns = useStatusColumns(cards, initial, subscribe);

  const cloudRows = Object.entries(cloud).filter(([, c]) => !c.ended && (!search || c.title.toLowerCase().includes(search.toLowerCase())));
  const goProject = goWs ? (projects.data?.rows.find((p) => p.id === goWs.project_id) ?? null) : null;
  const canOpen = target !== null;

  const projectRows = (projects.data?.rows ?? []).filter((p) => !search || p.name.toLowerCase().includes(search.toLowerCase()));
  const sortedSessions = [...visible]
    .filter((s) => !search || s.title.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (sort === 'name' ? a.title.localeCompare(b.title) : b.startedAt - a.startedAt));

  return (
    <div data-slot="terminals-page" className="grid h-[calc(100dvh-4rem)] min-h-[520px] w-full grid-cols-[260px_1fr] gap-3 p-3">
      {/* Left list: projects, their workspaces, then sessions. */}
      <aside data-region="list" aria-label="Projects and sessions" className="flex min-h-0 flex-col gap-2 rounded-nested glass-well p-2.5">
        <Input aria-label="Search terminals" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="flex items-center gap-2 text-faint text-g-muted">
          <span>Sort</span>
          <ToggleGroup size="compact" value={[sort]} onValueChange={(v) => v[0] && setSort(v[0] as 'recent' | 'name')} aria-label="Sort">
            <ToggleGroupItem value="recent">Recent</ToggleGroupItem>
            <ToggleGroupItem value="name">Name</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          <section aria-label="Projects" className="flex flex-col gap-1">
            <p className="px-1 text-cap text-g-muted">Projects</p>
            {projectRows.length === 0 ? (
              <p className="px-1 text-faint text-g-muted">{projects.data?.available === false ? 'Projects come with Set up.' : 'No projects yet.'}</p>
            ) : (
              projectRows.map((p) => (
                <div key={p.id} data-slot="term-project" data-project={p.id} className="flex flex-col">
                  <div className="flex items-center gap-1">
                    <span className="min-w-0 flex-1 truncate px-1 text-body text-g-ink">{p.name}</span>
                    {/* Only the operator in the app can change projects (Go answers operator_required otherwise). */}
                    {local ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={`Project actions for ${p.name}`} />}>
                          <EllipsisVertical className="size-3.5" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem variant="danger" onClick={() => setRemoving(p)}>
                            {REMOVE_PROJECT_COPY.item}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </div>
                  {(workspaces.data?.rows ?? [])
                    .filter((w) => w.project_id === p.id && !w.archived_at)
                    .map((w) => (
                      <Link key={w.id} to="/terminals/$workspaceId" params={{ workspaceId: w.id }} className={cn('truncate rounded-[7px] px-2 py-1 text-faint text-g-muted outline-none hover:text-g-ink focus-visible:glass-focus', w.id === workspaceId && 'text-g-ink')}>
                        {w.name}
                        {w.branch ? <span className="ms-1.5 text-g-dim">{w.branch}</span> : null}
                      </Link>
                    ))}
                </div>
              ))
            )}
          </section>
          <section aria-label="Sessions" className="flex flex-col gap-1">
            <p className="px-1 text-cap text-g-muted">Sessions</p>
            {sortedSessions.length === 0 && cloudRows.length === 0 ? <p className="px-1 text-faint text-g-muted">No sessions running.</p> : null}
            {cloudRows.map(([id, c]) => (
              <div key={id} data-session-row={id} data-transport="cloud" className="flex items-center gap-2 rounded-[7px] px-1.5 py-1 text-faint">
                <span aria-label={STATUS_LABEL.idle} className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOT.idle)} />
                <span className="truncate text-g-ink">{c.title}</span>
                <span className="text-g-muted">{cloudMachines.find((m) => m.id === c.computerId)?.name ?? 'Cloud machine'}</span>
              </div>
            ))}
            {sortedSessions.map((s) => (
              <div key={s.id} data-session-row={s.id} className="flex items-center gap-2 rounded-[7px] px-1.5 py-1 text-faint">
                <span aria-label={STATUS_LABEL[s.status]} className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOT[s.status])} />
                <span className="truncate text-g-ink">{s.title}</span>
                <span className="text-g-muted">This Mac</span>
                {s.presetId ? <span className="text-g-muted">{presets.find((p) => p.id === s.presetId)?.label}</span> : null}
                <span className="ms-auto text-g-dim">{age(s.startedAt)}</span>
              </div>
            ))}
          </section>
        </div>
      </aside>

      <main className="flex min-h-0 min-w-0 flex-col gap-2">
        {/* Header */}
        <header data-region="header" className="flex flex-wrap items-center gap-2">
          <ToggleGroup size="sm" value={[where]} onValueChange={(v) => v[0] && setWhere(v[0] as 'local' | 'cloud')} aria-label="Where terminals run">
            <ToggleGroupItem value="local" disabled={!local}>
              Local
            </ToggleGroupItem>
            <ToggleGroupItem value="cloud">{`Cloud (${cloudMachines.length})`}</ToggleGroupItem>
          </ToggleGroup>
          {demo ? (
            <span data-slot="local-elsewhere" className="text-faint text-g-muted">
              {DEMO_COPY}
            </span>
          ) : !local ? (
            <span data-slot="local-elsewhere" className="text-faint text-g-muted">
              {TERM_COPY.localElsewhere}
            </span>
          ) : null}
          {where === 'cloud' && cloudMachines.length > 1 ? (
            <NativeSelect size="sm" aria-label="Cloud machine" value={machine?.id ?? ''} onChange={(e) => setMachineId(e.target.value)}>
              {cloudMachines.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </NativeSelect>
          ) : (
            <Badge variant="outline" data-slot="machine">
              {showLocal ? 'This Mac' : where === 'cloud' && machine ? machine.name : 'No cloud machine'}
            </Badge>
          )}
          {where === 'cloud' && machine && resources(machine.resources) ? (
            <span data-slot="machine-size" className="text-faint text-g-muted">
              {resources(machine.resources)}
            </span>
          ) : null}
          {showLocal ? <span className="text-faint text-g-muted">Starting folder: {goWs?.name ?? 'FounderOS home'}</span> : null}
          <div className="ms-auto flex items-center gap-1.5">
            <Button size="sm" variant="ghost" disabled={!showLocal || !activeLocal} onClick={resumeActive}>
              Resume
            </Button>
            <Button size="sm" variant="ghost" disabled={!local || !term?.scripts} onClick={() => setSetupOpen(true)}>
              Set up
            </Button>
            <Button size="sm" variant="ghost" data-slot="import-open" onClick={() => setImportOpen(true)}>
              {IMPORT_COPY.button}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" variant="ghost" disabled={!showLocal} />}>Tools</DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {/* Base UI needs the label inside a group (its error 31 otherwise). */}
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Launch an agent</DropdownMenuLabel>
                  {presets.map((p) => (
                    <DropdownMenuItem key={p.id} disabled={p.installed === false} disabledReason={p.installed === false ? 'Not installed' : undefined} onClick={() => void launch(p)}>
                      {p.label}
                      {p.installed === false ? <span className="ms-auto text-faint text-g-muted">Not installed</span> : null}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" variant="ghost" />}>More</DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={!local} onClick={() => setQuitOpen(true)} variant="danger">
                  Quit completely
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setView((v) => (v === 'board' ? 'panes' : 'board'))}>{view === 'board' ? 'Show terminals' : 'Show board'}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        {/* Tab strip */}
        <div data-region="tabs" className="flex h-9 shrink-0 items-center gap-1.5">
          <Tabs value={layout.activeTabId ?? ''} onValueChange={(v) => typeof v === 'string' && v && setLayout((s) => setActiveTab(s, v))} className="min-w-0 flex-1">
            <TabsList overflow="scroll" aria-label="Terminal tabs">
              {layout.tabs.map((t, i) =>
                renaming === t.id ? (
                  <Input
                    key={t.id}
                    autoFocus
                    aria-label="Tab name"
                    defaultValue={t.titleOverride ?? `Terminal ${i + 1}`}
                    className="h-7 w-36"
                    onBlur={(e) => {
                      const name = e.currentTarget.value;
                      setLayout((s) => renameTab(s, t.id, name));
                      setRenaming(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                  />
                ) : (
                  <TabsTrigger key={t.id} value={t.id} data-tab={t.id} onDoubleClick={() => setRenaming(t.id)}>
                    {t.titleOverride ?? `Terminal ${i + 1}`}
                  </TabsTrigger>
                ),
              )}
            </TabsList>
          </Tabs>
          {activeTab ? (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="sm" variant="ghost" aria-label="Tab menu" />}>Tab</DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setRenaming(activeTab.id)}>Rename</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setLayout((s) => reorderTab(s, activeTab.id, s.tabs.findIndex((t) => t.id === activeTab.id) - 1))}>Move left</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setLayout((s) => reorderTab(s, activeTab.id, s.tabs.findIndex((t) => t.id === activeTab.id) + 1))}>Move right</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="danger" onClick={() => setLayout((s) => closeTab(s, activeTab.id))}>
                  Close tab
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => void newTerminal()} disabled={!canOpen} aria-label="New terminal">
            <Plus className="size-3.5" />
            New terminal
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void split('right')} disabled={!canOpen} aria-label="Split right">
            <Columns2 className="size-3.5" />
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void split('bottom')} disabled={!canOpen} aria-label="Split down">
            <Rows2 className="size-3.5" />
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void onCopyContext()} disabled={!activeTab} aria-label="Copy context">
            <Copy className="size-3.5" />
            Copy context
          </Button>
          {activeCloud ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={!canPull}
              title={canPull ? undefined : local ? 'Pull to local takes a cloud terminal in a workspace with a branch.' : TERM_COPY.localElsewhere}
              onClick={() => {
                setPullError(null);
                setPullOpen(true);
              }}
            >
              Pull to local
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={!canMove}
              title={canMove ? undefined : !machine ? 'Cloud terminals come with a cloud machine.' : 'Move to cloud takes a terminal in a workspace with a branch.'}
              onClick={() => {
                setMove({ step: 'confirm' });
                setMoveOpen(true);
              }}
            >
              Move to cloud
            </Button>
          )}
          {activeCloud ? null : (
            <span data-slot="share" className="text-faint text-g-muted">
              {TERM_COPY.onlyThisMac}
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={() => setView((v) => (v === 'board' ? 'panes' : 'board'))} aria-pressed={view === 'board'} aria-label="Board">
            <LayoutGrid className="size-3.5" />
          </Button>
        </div>
        {/* One line kept for notices, so a notice never moves the body. */}
        <p role="status" className="h-4 shrink-0 truncate text-faint text-g-muted">
          {notice ?? ''}
        </p>

        {/* Body: the pane tree, or the board. */}
        <div ref={body} data-region="body" className="min-h-0 flex-1 rounded-nested glass-well">
          {demo && where === 'local' ? (
            <ScriptedPane />
          ) : where === 'cloud' && cloudMachines.length === 0 ? (
            <Empty className="size-full">
              <EmptyTitle>Cloud</EmptyTitle>
              <EmptyDescription>Not configured. Cloud terminals run on a cloud machine.</EmptyDescription>
              <EmptyContent>
                <SetupLink slug="miosa" />
              </EmptyContent>
            </Empty>
          ) : !local && where === 'local' ? (
            <Empty className="size-full">
              <EmptyTitle>Local terminals</EmptyTitle>
              <EmptyDescription>{TERM_COPY.localElsewhere}</EmptyDescription>
            </Empty>
          ) : view === 'board' ? (
            <Board cards={cards} columns={columns} />
          ) : activeTab ? (
            <PaneTree
              key={activeTab.id}
              node={activeTab.layout}
              onResize={(path, pct) => setLayout((s) => resizeSplit(s, { tabId: activeTab.id, path, percentage: pct }))}
              renderPane={(paneId) => {
                const pane = activeTab.panes[paneId];
                if (!pane) return null;
                const sid = pane.data.sessionId;
                const c = sid ? cloud[sid] : undefined;
                const onXterm = (x: XTerm | null) => {
                  if (x) xterms.current.set(paneId, x);
                  else xterms.current.delete(paneId);
                };
                const onFocusChange = (f: boolean) => {
                  focusedPane.current = f ? paneId : null;
                  if (f) setLayout((s) => setActivePane(s, activeTab.id, paneId));
                };
                // A fresh pane in the same place, on a new shell where the old one ran.
                const swapShell = async (at: Target | null) => {
                  const id = await openShell(at);
                  if (!id) return;
                  setLayout((s) => {
                    const fresh = newId('pane');
                    const t = s.tabs.find((x) => x.id === activeTab.id);
                    if (!t || !t.panes[paneId]) return s;
                    const panes = { ...t.panes };
                    delete panes[paneId];
                    panes[fresh] = {
                      id: fresh,
                      kind: 'terminal',
                      data: { sessionId: id },
                    };
                    const swap = (n: typeof t.layout): typeof t.layout =>
                      n.type === 'pane'
                        ? n.paneId === paneId
                          ? { type: 'pane', paneId: fresh }
                          : n
                        : {
                            ...n,
                            first: swap(n.first),
                            second: swap(n.second),
                          };
                    return {
                      ...s,
                      tabs: s.tabs.map((x) =>
                        x.id === t.id
                          ? {
                              ...t,
                              panes,
                              layout: swap(t.layout),
                              activePaneId: fresh,
                            }
                          : x,
                      ),
                    };
                  });
                };
                if (c && sid) {
                  const m = cloudMachines.find((x) => x.id === c.computerId);
                  return (
                    <div
                      className={cn('size-full p-1', activeTab.activePaneId === paneId && 'ring-1 ring-g-line rounded-nested')}
                      onMouseDown={() => setLayout((s) => setActivePane(s, activeTab.id, paneId))}
                    >
                      <CloudPane
                        key={pane.id}
                        sessionId={sid}
                        computerId={c.computerId}
                        title={activeTab.titleOverride ?? c.title}
                        initialInput={c.input}
                        onXterm={onXterm}
                        onFocusChange={onFocusChange}
                        onEnded={(e) => void endCloudSession(sid, e.reason, e.reason === 'exit' ? e.code : undefined).catch(() => undefined)}
                        onNewShell={
                          m
                            ? () =>
                                void swapShell({
                                  kind: 'cloud',
                                  computerId: m.id,
                                  name: m.name,
                                })
                            : undefined
                        }
                      />
                    </div>
                  );
                }
                // Until Go's session list is in, a pane the daemon doesn't know may be a cloud one.
                if (sid && goSessions.isPending && !sessions.some((x) => x.id === sid)) {
                  return <div data-slot="terminal-pane" data-state="connecting" className="size-full" />;
                }
                return (
                  <div className={cn('size-full p-1', activeTab.activePaneId === paneId && 'ring-1 ring-g-line rounded-nested')} onMouseDown={() => setLayout((s) => setActivePane(s, activeTab.id, paneId))}>
                    <TerminalPane
                      key={pane.id}
                      bridge={term}
                      sessionId={pane.data.sessionId}
                      workspaceId={workspaceId}
                      title={activeTab.titleOverride ?? 'Terminal'}
                      onXterm={onXterm}
                      onFocusChange={onFocusChange}
                      onNewShell={() => void swapShell(local ? { kind: 'local' } : null)}
                    />
                  </div>
                );
              }}
            />
          ) : (
            <Empty className="size-full" data-slot="terminals-empty">
              <SquareTerminal className="size-5 text-g-muted" />
              <EmptyTitle>No terminals open</EmptyTitle>
              <EmptyDescription>Terminals keep running when you close this page or quit the app.</EmptyDescription>
              <EmptyContent>
                <Button onClick={() => void newTerminal()} disabled={!canOpen}>
                  New terminal
                </Button>
                <Button variant="ghost" data-slot="import-open" onClick={() => setImportOpen(true)}>
                  {IMPORT_COPY.button}
                </Button>
              </EmptyContent>
            </Empty>
          )}
        </div>
      </main>

      <SetupSheet
        open={setupOpen}
        onOpenChange={setSetupOpen}
        scripts={local ? (term?.scripts ?? null) : null}
        project={goProject ? { id: goProject.id, name: goProject.name } : null}
        workspaceId={goWs?.id ?? null}
        onRan={(sessionId, phase) => {
          refresh();
          act((s) =>
            addTab(s, {
              sessionId,
              title: phase === 'setup' ? 'Setup' : phase === 'run' ? 'Run' : 'Teardown',
            }),
          );
          setWhere('local');
        }}
      />
      <ImportSheet
        open={importOpen}
        onOpenChange={setImportOpen}
        bridge={importBlocked === null ? (term?.import ?? null) : null}
        blocked={importBlocked}
        onSaved={() => {
          void queryClient.invalidateQueries({ queryKey: terminalsKeys.projects });
          void queryClient.invalidateQueries({ queryKey: terminalsKeys.workspaces });
        }}
      />
      <MoveToCloudDialog open={moveOpen} onOpenChange={setMoveOpen} machine={machine?.name ?? 'a cloud machine'} branch={goWs?.branch ?? null} state={move} onMove={() => void doMove()} />
      <PullToLocalDialog open={pullOpen} onOpenChange={setPullOpen} branch={cloudWs?.branch ?? 'the branch'} error={pullError} working={pullWorking} onPull={(into) => void doPull(into)} />

      <AlertDialog open={confirmBin !== null} onOpenChange={(o) => !o && setConfirmBin(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmBin ? `${confirmBin.preset.label} runs from a new file` : 'Confirm the new file'}</AlertDialogTitle>
            <AlertDialogDescription>
              FounderOS launches an agent only from the file you confirmed on this Mac. It now resolves to <code className="font-mono">{confirmBin?.realpath}</code>. Confirm only if you updated or reinstalled it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onAction={async () => {
                const c = confirmBin;
                setConfirmBin(null);
                if (c) await launch(c.preset, c.realpath);
              }}
            >
              Confirm and launch
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)} tone="danger">
        <AlertDialogContent data-slot="remove-project">
          <AlertDialogHeader>
            <AlertDialogTitle>{REMOVE_PROJECT_COPY.title(removing?.name ?? 'this project')}</AlertDialogTitle>
            <AlertDialogDescription>{REMOVE_PROJECT_COPY.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onAction={async () => {
                const p = removing;
                if (!p) return;
                // A refusal (another Mac's project, not the operator) stays in the dialog with Go's sentence.
                await removeProject(p.id);
                setNotice(REMOVE_PROJECT_COPY.done(p.name));
                await Promise.all([queryClient.invalidateQueries({ queryKey: terminalsKeys.projects }), queryClient.invalidateQueries({ queryKey: terminalsKeys.workspaces })]);
              }}
            >
              {REMOVE_PROJECT_COPY.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={quitOpen} onOpenChange={setQuitOpen} tone="danger">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Quit completely?</AlertDialogTitle>
            <AlertDialogDescription>This ends every terminal on this Mac, agents included, and stops the terminal service.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onAction={async () => {
                await term?.quitCompletely();
                setLayout(emptyWorkspace());
                refresh();
              }}
            >
              Quit completely
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
