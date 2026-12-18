/**
 * The pane kinds TERMINAL can show, for Paradev's pane engine: `<Workspace>`
 * looks a pane's `kind` up here to draw its body, its title and its icon.
 *
 *   terminal   a login shell, or `claude` / `codex` inside one
 *   diff       one changed file's diff, opened from the right panel's Changes tab
 *   file       one file, read-only, opened from its Files tab
 *
 * To add a kind:
 *   1. add its data type to `PaneData` in pane-data.ts;
 *   2. add its definition below, keyed by the kind's name;
 *   3. open one with the workspace's store: `store.getState().addTab({ panes:
 *      [{ kind, data }] })`, or `splitPane` / `openPane` (see commands.ts and
 *      panel/open-panes.ts).
 * A pane that is only a view (no process behind it) can set `keepAlive: true`
 * to stay mounted while its tab is hidden. Terminals do not need it: their
 * xterm lives in terminal-runtime.ts whatever is mounted.
 *
 * The diff and file definitions follow Paradev's usePaneRegistry (MIT, see
 * THIRD_PARTY_NOTICES.md): the title in italics while the pane is a preview,
 * a click on the header keeps it, and the menu's last entry named for what it
 * closes.
 */
import type { ContextMenuActionConfig, PaneRegistry } from '@superset/panes';
import { File as FileIcon, GitCompareArrows } from 'lucide-react';
import { AttachMedia } from './AttachMedia';
import { PresetIcon } from './PresetIcon';
import { DIFF_KIND, FILE_KIND, paneTitle, TERMINAL_KIND, type PaneData } from './pane-data';
import { DiffPane, DiffPaneMenu } from './panel/DiffPane';
import { FilePane } from './panel/FilePane';
import { PaneFileTitle } from './panel/pane-parts';
import { TerminalPane } from './TerminalPane';
import { terminalSignals } from './terminal-runtime';

/** The pane menu with "Close Pane" reworded for the kind, as Paradev does. */
const closeLabelled =
  (label: string) =>
  (_context: unknown, defaults: ContextMenuActionConfig<PaneData>[]): ContextMenuActionConfig<PaneData>[] =>
    defaults.map((action) => (action.key === 'close-pane' ? { ...action, label } : action));

export const PANE_REGISTRY: PaneRegistry<PaneData> = {
  [TERMINAL_KIND]: {
    renderPane: (context) => <TerminalPane context={context} />,
    renderHeaderExtras: ({ pane, actions }) => pane.data.kind === TERMINAL_KIND &&
      <AttachMedia session={{ ...pane.data, paneId: pane.id }} onSelect={actions.focus} />,
    // "Shell", unless the pane has a title of its own (an agent pane does: its command).
    getTitle: (pane) => paneTitle(pane),
    // What the shell reports as its title, live, for the tab.
    titleSource: (pane) => terminalSignals.titleSource(pane.id),
    getIcon: ({ pane }) => <PresetIcon id={pane.data.kind === TERMINAL_KIND ? pane.data.preset : 'shell'} className="size-3.5" />,
  },
  [DIFF_KIND]: {
    renderPane: (context) => <DiffPane context={context} />,
    getTitle: (pane) => paneTitle(pane),
    getIcon: () => <GitCompareArrows className="size-3.5" />,
    renderTitle: (context) => <PaneFileTitle context={context} icon={<GitCompareArrows className="size-3.5 shrink-0" />} />,
    renderHeaderExtras: () => <DiffPaneMenu />,
    onHeaderClick: (context) => context.actions.pin(),
    keepAlive: true,
    contextMenuActions: closeLabelled('Close Diff'),
  },
  [FILE_KIND]: {
    renderPane: (context) => <FilePane context={context} />,
    getTitle: (pane) => paneTitle(pane),
    getIcon: () => <FileIcon className="size-4" />,
    renderTitle: (context) => <PaneFileTitle context={context} icon={<FileIcon className="size-3.5 shrink-0" />} />,
    onHeaderClick: (context) => context.actions.pin(),
    keepAlive: true,
    contextMenuActions: closeLabelled('Close File'),
  },
};
