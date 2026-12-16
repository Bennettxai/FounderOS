import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Terminal as XTerm } from "@xterm/xterm";
import {
  openWindow,
  registerRenderer,
  type CaptureFn,
  type KindRenderer,
  type LiveProps,
  type SnapshotProps,
} from "@/canvas";
import { getWorkspaceId, useWorkspaceId } from "@/api/workspace";
import { ApiError } from "@/lib/api-error";
import { useLocalOperator } from "@/lib/launch";
import { WindowState, NotConfigured, UnlinkedCloudWindow } from "@/canvas/kinds/renderers/shared";
import { Button } from "@/components/ui/button";
import { useModuleStates } from "@/lib/modules";
import { atLeast, useRole } from "@/modules/agents/role";
import { useOnline } from "@/pwa/runtime";
import { computersQuery } from "@/modules/compute/api";
import { endCloudSession, goSessionsQuery } from "../api";
import { isSessionCreator, useLocalSessions } from "./session-access";
import { CloudPane } from "../cloud-pane";
import { TERM_COPY, termBridge } from "../bridge";
import { TerminalPane } from "../pane";
import { PortsStrip, previewUrl, useSessionPorts } from "../ports";

/**
 * Terminal windows on the canvas (T-21 to T-23, T §3.6): the renderer slot
 * for `terminal_local` (ref `pty_session`) and `terminal_cloud` (ref
 * `exec_session`) in C's kind registry. A window holds one session; its
 * props carry session ids only (K1, P-T-5), and its title says where it
 * runs, never a path.
 *
 * Level of detail is C's (assignLod with C's thresholds and the webgl
 * budget). T only draws each level:
 * - hot: xterm with @xterm/addon-webgl (a lost context falls back to DOM);
 * - warm: xterm with the DOM renderer, still subscribed;
 * - cold, frozen: local xterm detaches from its daemon. The pane shows the
 *   last screen as text in the kit's terminal frame. Rewarming attaches
 *   again and gets the screen as it is now.
 * Closing a window docks it (K1): the session keeps running. Cloud exec
 * connections keep their DOM terminal even offscreen, since detaching
 * would terminate the process on a host without tmux.
 */

export type TerminalWindowProps = { session_ids?: string[]; layout?: unknown };

export const WHERE_LOCAL = "This Mac";
export const TITLE_LOCAL = `Terminal · ${WHERE_LOCAL}`;

function sessionOf(
  win:
    | LiveProps<TerminalWindowProps>["win"]
    | SnapshotProps<TerminalWindowProps>["win"],
): string | null {
  return win.ref?.id ?? win.props.session_ids?.[0] ?? null;
}

/** The screen as text, for the cold snapshot: the visible rows and a little above. */
export function screenText(x: Pick<XTerm, "buffer" | "rows">): string {
  const b = x.buffer.active;
  const end = b.length;
  const start = Math.max(0, end - Math.max(x.rows, 24) - 20);
  const lines: string[] = [];
  for (let i = start; i < end; i++)
    lines.push(b.getLine(i)?.translateToString(true) ?? "");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}

/** A saved window is not authority to attach to a machine-wide daemon id. */
function TerminalLive(props: LiveProps<TerminalWindowProps>) {
  const id = sessionOf(props.win);
  const workspaceId = useWorkspaceId();
  const [workspace] = React.useState(workspaceId);
  const { userId } = useRole();
  const { operator, pending } = useLocalOperator();
  const modules = useModuleStates();
  const term =
    id &&
    workspace &&
    workspace === workspaceId &&
    userId &&
    operator &&
    modules.isSuccess &&
    modules.data?.terminals !== false
      ? termBridge()
      : null;
  const sessions = useQuery({ ...goSessionsQuery, enabled: !!term });
  const local = useLocalSessions(term, workspaceId);
  const row = sessions.data?.rows.find(
    (s) => s.transport === "local" && s.daemon_session_id === id,
  );
  // A cached entry alone cannot establish that the daemon still has this shell.
  const checkingDaemon = local.isFetching && !local.isFetchedAfterMount;
  const alive =
    local.isSuccess &&
    local.isFetchedAfterMount &&
    local.data.some((s) => s.id === id);
  const registering =
    !!term && alive && sessions.isSuccess && sessions.data.available && !row;
  const refetch = sessions.refetch;
  // Electron reports newly opened sessions to the workspace asynchronously.
  // Coalesce retries across windows. A missing registration never grants access.
  React.useEffect(() => {
    if (!registering) return;
    const timers = [200, 750, 2000, 5000].map((ms) =>
      setTimeout(() => void refetch({ cancelRefetch: false }), ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [registering, refetch]);
  if (
    pending ||
    modules.isPending ||
    (term && (sessions.isPending || local.isPending || checkingDaemon))
  )
    return (
      <WindowState title={TITLE_LOCAL} state="loading" line="Checking access" />
    );
  if (
    !term ||
    !alive ||
    !sessions.isSuccess ||
    !row ||
    !isSessionCreator(row, userId) ||
    row.ended_at ||
    row.status === "exited"
  )
    return (
      <WindowState
        title={TITLE_LOCAL}
        state="unavailable"
        line="This session is unavailable in this workspace."
      >
        {term ? (
          <Button
            size="sm"
            onClick={() => {
              void local.refetch();
              void refetch();
            }}
          >
            Check again
          </Button>
        ) : null}
      </WindowState>
    );
  return <LocalPane {...props} />;
}

function LocalPane({
  win,
  level,
  provideSnapshot,
}: LiveProps<TerminalWindowProps>) {
  const id = sessionOf(win);
  const xterm = React.useRef<XTerm | null>(null);
  // WebGL only while hot, and never again in this window after a lost context.
  const [glLost, setGlLost] = React.useState(false);
  React.useEffect(
    () =>
      provideSnapshot((() =>
        xterm.current
          ? { type: "text", text: screenText(xterm.current) }
          : null) as CaptureFn),
    [provideSnapshot],
  );
  const term = termBridge();
  const ports = useSessionPorts(term, id);
  // Preview: a browser_embed beside this terminal (to its right).
  const preview = (port: number) =>
    void openWindow(
      {
        kind: "browser_embed",
        ref: null,
        props: { url: previewUrl(port) },
        title: `Port ${port}`,
      },
      { x: win.rect.x + win.rect.w + 24, y: win.rect.y },
    ).catch(() => undefined);
  return (
    <div
      data-terminal-window={id ?? ""}
      data-level={level}
      className="flex size-full flex-col"
    >
      {term ? (
        <PortsStrip
          ports={ports}
          term={term}
          onPreview={(p) => preview(p.port)}
        />
      ) : null}
      <div className="min-h-0 flex-1">
        <TerminalPane
          key={`${id}:${level === "hot" && !glLost ? "webgl" : "dom"}`}
          sessionId={id}
          title={win.title || TITLE_LOCAL}
          renderer={level === "hot" && !glLost ? "webgl" : "dom"}
          onXterm={(x) => {
            xterm.current = x;
          }}
          onContextLost={() => setGlLost(true)}
        />
      </div>
    </div>
  );
}

function TerminalSnapshot({
  win,
  snapshot,
}: SnapshotProps<TerminalWindowProps>) {
  const text = snapshot && snapshot.type === "text" ? snapshot.text : "";
  return (
    <div
      data-slot="terminal"
      data-variant="snapshot"
      data-terminal-window={sessionOf(win) ?? ""}
      className="flex size-full flex-col overflow-hidden rounded-nested glass-well bg-[var(--gl-layer-well)]"
    >
      <div className="flex items-center gap-2 border-b border-g-line px-3.5 py-2 text-faint text-g-muted">
        <span className="font-mono">{win.title || TITLE_LOCAL}</span>
      </div>
      <pre
        data-slot="terminal-snapshot"
        className="min-h-0 flex-1 overflow-hidden px-3 py-1.5 font-mono text-[12.5px] leading-[1.25] text-g-ink"
      >
        {text}
      </pre>
    </div>
  );
}

export const terminalLocalRenderer: KindRenderer<TerminalWindowProps> = {
  kind: "terminal_local",
  Live: TerminalLive,
  Snapshot: TerminalSnapshot,
  badge: () => ({ label: WHERE_LOCAL, tone: "neutral" }),
  /** The Add window menu: a new shell in the daemon, then the window on it. */
  create: async () => {
    const term = termBridge();
    if (!term) throw new Error(TERM_COPY.localElsewhere);
    const { sessionId } = await term.open({ cols: 100, rows: 30 });
    return {
      ref: { type: "pty_session", id: sessionId },
      props: { session_ids: [sessionId] },
      title: TITLE_LOCAL,
    };
  },
};

/** Restoring a saved canvas never opens an exec stream without a deliberate connection. */
function CloudLive({ win, setKeepAlive }: LiveProps<TerminalWindowProps>) {
  const id = sessionOf(win);
  const workspaceId = useWorkspaceId();
  const [workspace] = React.useState(workspaceId);
  const { role, userId } = useRole();
  const online = useOnline();
  const modules = useModuleStates();
  const enabled =
    !!id &&
    !!userId &&
    !!workspace &&
    workspace === workspaceId &&
    modules.data !== undefined &&
    modules.data?.compute !== false &&
    modules.data?.terminals !== false &&
    atLeast(role, "manager");
  const sessions = useQuery({ ...goSessionsQuery, enabled });
  const computers = useQuery({ ...computersQuery(), enabled });
  const state = (line: string) => (
    <WindowState title="Cloud terminal" line={line} state="cloud" />
  );
  if (!id) return <UnlinkedCloudWindow title="Cloud terminal" />;
  if (modules.isPending) return state("Checking access");
  if (!enabled)
    return state("Cloud terminals need Compute and a manager role or higher.");
  const errors = [sessions.error, computers.error, modules.error];
  const failed = errors.some(Boolean);
  if (
    errors.some(
      (e) => e instanceof ApiError && (e.status === 401 || e.status === 403),
    )
  )
    return state("This session is unavailable.");
  if (!sessions.data || !computers.data)
    return state(failed ? "Could not load this session." : "Loading");
  const session = sessions.data.rows.find(
    (s) =>
      s.id === id && s.transport === "cloud" && isSessionCreator(s, userId),
  );
  if (!session?.computer_id) return state("This session is unavailable.");
  if (session.ended_at || session.status === "exited")
    return state(TERM_COPY.ended);
  if (computers.data.source.state === "not_set_up")
    return <NotConfigured title="Cloud terminal" slug="miosa" />;
  const machine = computers.data.items.find(
    (c) => c.id === session.computer_id && c.kind !== "own_machine",
  );
  // The provider can return HTTP 200 and an incomplete machine list on a
  // failed poll. This says nothing about a connection already in use.
  const source = computers.data.source;
  const readFailed =
    source.state === "error" ||
    (!!source.sandbox_error && (!machine || machine.kind === "miosa_sandbox"));
  if (machine ? machine.status !== "running" : !readFailed)
    return state("This session needs a running cloud machine.");
  return (
    <CloudConnection
      key={JSON.stringify([session.id, session.computer_id, userId])}
      sessionId={session.id}
      machineId={session.computer_id}
      machineName={machine?.name ?? "Cloud terminal"}
      title={win.title || "Cloud terminal"}
      failed={failed || readFailed || !online}
      setKeepAlive={setKeepAlive}
    />
  );
}

/** Loss of access unmounts this consent. A failed background refresh may retain
 * an existing connection, but cannot authorize opening a new one. */
function CloudConnection({
  sessionId,
  machineId,
  machineName,
  title,
  failed,
  setKeepAlive,
}: {
  sessionId: string;
  machineId: string;
  machineName: string;
  title: string;
  failed: boolean;
  setKeepAlive?: (connected: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const workspace = useWorkspaceId();
  const [connected, setConnected] = React.useState(false);
  React.useEffect(() => () => setKeepAlive?.(false), [setKeepAlive]);
  if (!connected && failed)
    return (
      <WindowState
        title="Cloud terminal"
        line="Could not load this session."
        state="cloud"
      />
    );
  if (!connected)
    return (
      <WindowState
        title={machineName}
        state="ready"
        line="Without tmux, leaving this space or disconnecting ends this shell."
      >
        <Button
          size="sm"
          onClick={() => {
            setKeepAlive?.(true);
            setConnected(true);
          }}
        >
          Connect
        </Button>
      </WindowState>
    );
  return (
    <CloudPane
      sessionId={sessionId}
      computerId={machineId}
      title={title}
      onEnded={(event) => {
        setKeepAlive?.(false);
        // Losing an exec stream does not prove the remote process exited.
        if (event.reason !== "exit" || !workspace || getWorkspaceId() !== workspace)
          return;
        void endCloudSession(sessionId, "exit", event.code)
          .then((ended) => {
            // Workspaces share the session query key. The user may have
            // switched while the PATCH was in flight.
            if (getWorkspaceId() !== workspace || ended.id !== sessionId)
              return;
            queryClient.setQueryData(goSessionsQuery.queryKey, (current) =>
              current && {
                ...current,
                rows: current.rows.map((row) =>
                  row.id === sessionId ? ended : row,
                ),
              },
            );
          })
          .catch(() => undefined);
      }}
    />
  );
}

export const terminalCloudRenderer: KindRenderer<TerminalWindowProps> = {
  kind: "terminal_cloud",
  Live: CloudLive,
  Snapshot: TerminalSnapshot,
  badge: () => ({ label: "Cloud", tone: "neutral" }),
};

let undo: Array<() => void> | null = null;

/** Register both kinds' renderers once (idempotent). */
export function registerTerminalRenderers(): void {
  if (undo) return;
  undo = [
    registerRenderer(terminalLocalRenderer),
    registerRenderer(terminalCloudRenderer),
  ];
}

export function unregisterTerminalRenderers(): void {
  for (const u of undo ?? []) u();
  undo = null;
}
