import * as React from "react";
import type { Terminal as XTerm } from "@xterm/xterm";
import {
  openWindow,
  registerRenderer,
  type CaptureFn,
  type KindRenderer,
  type LiveProps,
  type SnapshotProps,
} from "@/canvas";
import { SetupLink } from "@/modules/connections/setup-link";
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
 * - cold, frozen: no xterm and no subscription (the pane detached); the
 *   last screen as text in the kit's terminal frame. Rewarming attaches
 *   again and gets the screen as it is now.
 * Closing a window docks it (K1): the session keeps running.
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

function TerminalLive({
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

function CloudNotConfigured() {
  return (
    <div
      data-slot="terminal-cloud"
      className="flex size-full flex-col items-center justify-center gap-3 p-6 text-body text-g-muted"
    >
      <span>Not configured. Cloud terminals run on a cloud machine.</span>
      <SetupLink slug="miosa" />
    </div>
  );
}

/**
 * `terminal_cloud`: cloud panes run on M06's exec stream (T-37). Until a
 * cloud machine is set up the window keeps its frame and says so.
 */
export const terminalCloudRenderer: KindRenderer<TerminalWindowProps> = {
  kind: "terminal_cloud",
  Live: CloudNotConfigured,
  Snapshot: CloudNotConfigured,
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
