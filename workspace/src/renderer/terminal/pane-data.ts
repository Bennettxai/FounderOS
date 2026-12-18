/**
 * What a pane holds in the pane store (Paradev's `Pane<TData>`): its kind and
 * the little it needs to come back to life. `PaneData` is the union of every
 * kind TERMINAL can show: a terminal, one changed file's diff, one file. A
 * new kind adds its data type here and its definition to pane-registry.tsx.
 *
 * Nothing live goes in here: a terminal's xterm and its session belong to
 * terminal-runtime.ts, keyed by the pane's id; a diff or a file is fetched by
 * its pane from what is written here.
 */
import type { CreatePaneInput, Pane } from '@superset/panes';
import type { PtyCwd } from '../../shared/ipc-schemas';
import { presetLabel, TERMINAL_PRESETS, type PresetId } from '../../shared/presets';
import type { GitScope } from '../../shared/workspace-data';

export const TERMINAL_KIND = 'terminal';
export const DIFF_KIND = 'diff';
export const FILE_KIND = 'file';

export type TerminalPaneData = {
  kind: typeof TERMINAL_KIND;
  /** What runs in it: a login shell, or plain `claude` / `codex` inside one. */
  preset: PresetId;
  /** Where it started: Home, the repo, or a listed workspace's folder. */
  cwd: PtyCwd;
};

/** One changed file's diff, read from main with `git.diff`. Read-only. */
export type DiffPaneData = {
  kind: typeof DIFF_KIND;
  /** The workspace's folder, as main knows it. */
  root: string;
  /** Relative to the root. */
  path: string;
  /** Where a renamed file was. */
  oldPath: string | null;
  /** What the file is compared with: the base branch, or the last commit. */
  scope: GitScope;
};

/** One file of the workspace, read from main with `files.read`. Read-only. */
export type FilePaneData = {
  kind: typeof FILE_KIND;
  root: string;
  /** Relative to the root. */
  path: string;
};

/** Every pane kind's data. */
export type PaneData = TerminalPaneData | DiffPaneData | FilePaneData;

type PaneLike = Pick<Pane<PaneData>, 'kind' | 'data'>;

export function isTerminalPane(pane: PaneLike): pane is PaneLike & { data: TerminalPaneData } {
  return pane.kind === TERMINAL_KIND && pane.data.kind === TERMINAL_KIND;
}

export function isDiffPane(pane: PaneLike): pane is PaneLike & { data: DiffPaneData } {
  return pane.kind === DIFF_KIND && pane.data.kind === DIFF_KIND;
}

export function isFilePane(pane: PaneLike): pane is PaneLike & { data: FilePaneData } {
  return pane.kind === FILE_KIND && pane.data.kind === FILE_KIND;
}

/** The command a preset runs, or null for the plain shell. */
export function presetCommand(preset: PresetId): string | null {
  return TERMINAL_PRESETS.find((p) => p.id === preset)?.command ?? null;
}

/** What a preset is called on its button: the command it runs, or "Shell". */
export function presetName(preset: PresetId): string {
  return presetCommand(preset) ?? presetLabel(preset);
}

/**
 * A new terminal pane. An agent pane is titled with its command ("claude"),
 * as Paradev titles a preset's pane; a shell has no fixed title, so its tab
 * shows what the shell reports.
 */
export function terminalPane(preset: PresetId, cwd: PtyCwd): CreatePaneInput<PaneData> {
  const command = presetCommand(preset);
  return {
    kind: TERMINAL_KIND,
    ...(command ? { titleOverride: command } : {}),
    data: { kind: TERMINAL_KIND, preset, cwd },
  };
}

export type DiffTarget = Omit<DiffPaneData, 'kind'>;
export type FileTarget = Omit<FilePaneData, 'kind'>;

/**
 * A new diff pane. It starts unpinned, a preview in Paradev's sense: the next
 * file opened takes its place until it is pinned (open-panes.ts).
 */
export function diffPane(target: DiffTarget, pinned = false): CreatePaneInput<PaneData> {
  return { kind: DIFF_KIND, pinned, data: { kind: DIFF_KIND, root: target.root, path: target.path, oldPath: target.oldPath, scope: target.scope } };
}

/** A new file viewer pane; a preview until pinned, like a diff pane. */
export function filePane(target: FileTarget, pinned = false): CreatePaneInput<PaneData> {
  return { kind: FILE_KIND, pinned, data: { kind: FILE_KIND, root: target.root, path: target.path } };
}

const lastSegment = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** A pane's title when it has no override and reports none itself. */
export function paneTitle(pane: PaneLike): string | undefined {
  if (isTerminalPane(pane)) return presetLabel(pane.data.preset);
  if (isDiffPane(pane) || isFilePane(pane)) return lastSegment(pane.data.path);
  return undefined;
}
