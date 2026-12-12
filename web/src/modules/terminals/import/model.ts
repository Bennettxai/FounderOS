/**
 * "Import from other tools" (T-41, T §3.12, CONTRACTS K10): the review
 * sheet's data, kept apart from the sheet so the grouping and the starting
 * ticks are tested on their own (model.test.ts).
 *
 * Main (desktop/src/main/terminals/importer) sends a K10 Preview and rows to
 * tick; the page only ever sends back row ids. Main already starts deleted
 * projects, archived workspaces and worktrees only the disk source found
 * unticked (CR76); defaultTicks applies the same rules again here, so a
 * main that forgot one still can't bring those in without a look.
 */

export type ImportSource = 'paradev-v2' | 'paradev-v1' | 'orca' | 'detector' | 'disk';

export type ImportSkipReason =
  | 'deleted'
  | 'archived'
  | 'detached'
  | 'outside_home'
  | 'not_git'
  | 'bypass_flag'
  | 'never_read'
  | 'parse_error'
  | 'cli_unavailable'
  | 'locked'
  | 'unreadable';

export interface ImportScriptCommand {
  phase: 'setup' | 'teardown' | 'run';
  command: string;
  file: string;
  cwd?: string;
}

export interface ImportRow {
  id: string;
  kind: 'project' | 'workspace' | 'preset';
  source: string;
  label: string;
  /** A path, or a preset's command and args (never env). */
  detail: string;
  checked: boolean;
  reason?: ImportSkipReason;
  /** Found only by the disk source (CR76). */
  untracked?: boolean;
  /** A workspace's project row id. */
  project?: string;
  /** A project's scripts from its repo config: shown, never run on import. */
  commands?: ImportScriptCommand[];
}

export interface ImportPreview {
  sources: {
    source: string;
    found: { projects: number; workspaces: number; presets: number };
    skipped: { reason: ImportSkipReason }[];
  }[];
}

export interface ImportResult {
  created: Record<string, number>;
  updated: Record<string, number>;
  /** CR82: projects removed from Terminals that this import brought back, with their workspaces. Absent from an app older than it. */
  restored?: Record<string, number>;
  skipped: number;
}

/** window.fos.term.import (desktop/src/preload/fos-types.ts). */
export interface ImportBridge {
  preview(): Promise<{ preview: ImportPreview; rows: ImportRow[] }>;
  commit(rowIds: string[]): Promise<ImportResult>;
}

/** Why this window can't import, when it can't. */
export type ImportBlocked = 'browser' | 'checking' | 'not_operator' | 'demo' | 'old_app';

/** Copy the sheet and the tests read (exact strings). */
export const IMPORT_COPY = {
  button: 'Import from other tools',
  title: 'Import from other tools',
  description: 'Review the setup FounderOS found on this Mac, then save the rows you want. Everything comes in by reference: nothing is copied, moved or deleted, and no script runs.',
  blocked: {
    browser: 'Importing from other tools runs in the FounderOS app on this Mac, not in a browser tab.',
    checking: 'Checking whether this window can import.',
    not_operator: "Importing from other tools runs only for this install's operator, in the FounderOS app on this Mac.",
    demo: "The demo workspace doesn't import from this Mac.",
    old_app: "This version of the FounderOS app can't import yet. Update it, then try again.",
  } satisfies Record<ImportBlocked, string>,
  loading: "Looking at this Mac's setup.",
  nothing: 'Nothing to import. No projects, workspaces or agent presets from other tools were found on this Mac.',
  refused: "FounderOS's read guard refused every file the import asked to open, so nothing was read.",
  scriptsNote: 'Shown before first run, not run now.',
  saved: 'Saved.',
  undo: 'Nothing on this Mac was copied, moved or deleted, and no script ran, so there is nothing on disk to undo. To take a project back out, use Remove from Terminals on it in the Projects list, which changes nothing on disk either. Importing again updates these same rows instead of adding copies, and rows you left unticked can come in then.',
  previewFailed: "The import couldn't read this Mac's setup.",
  saveFailed: "The import couldn't be saved.",
} as const;

export const SOURCE_ORDER: readonly ImportSource[] =['paradev-v2', 'paradev-v1', 'orca', 'detector', 'disk'];

/**
 * Plain descriptive labels (CR45, run rule 2): no logos, never our branding.
 * The branding check (scripts/fos/terminals/branding-check.mjs) allows the
 * two tool names only as whole literals, so they stay that way here.
 */
export const SOURCE_LABEL: Record<ImportSource, string> = {
  'paradev-v2': 'Paradev',
  'paradev-v1': 'Paradev',
  orca: 'Orca',
  detector: 'Other worktree tools',
  disk: 'Git worktrees on disk',
};

/** A second line that tells the two Paradev sources apart, and says what the others are. */
export const SOURCE_NOTE: Record<ImportSource, string> = {
  'paradev-v2': 'Projects, workspaces and agent presets',
  'paradev-v1': 'From an earlier version',
  orca: 'Repos and worktrees',
  detector: 'Worktree folders other tools keep in your home folder',
  disk: 'Found by git only; no tool tracks them, so they start unticked',
};

export const REASON_LABEL: Record<ImportSkipReason, string> = {
  deleted: 'Deleted in its tool (listed above, unticked)',
  archived: 'Archived (listed above, unticked)',
  detached: 'Detached worktree with no branch checked out',
  outside_home: 'Outside your home folder',
  not_git: 'Missing, or not a git repository or worktree',
  bypass_flag: 'Agent preset that turns off its permission checks',
  never_read: 'A file FounderOS never reads',
  parse_error: "Couldn't be read as expected",
  cli_unavailable: "The tool's command line didn't answer",
  locked: 'The file was locked by its tool',
  unreadable: "Couldn't be opened",
};

const REASON_ORDER: readonly ImportSkipReason[] = [
  'deleted',
  'archived',
  'detached',
  'outside_home',
  'not_git',
  'bypass_flag',
  'never_read',
  'locked',
  'unreadable',
  'parse_error',
  'cli_unavailable',
];

/** The guard's own refusals: when they are all a preview holds, the guard refused, not "nothing found". */
const REFUSALS: ReadonlySet<ImportSkipReason> = new Set(['never_read', 'locked', 'unreadable']);

export function sourceLabel(source: string): string {
  return (SOURCE_LABEL as Record<string, string>)[source] ?? source;
}

export function sourceNote(source: string): string | null {
  return (SOURCE_NOTE as Record<string, string>)[source] ?? null;
}

const rank = (s: string) => {
  const i = SOURCE_ORDER.indexOf(s as ImportSource);
  return i < 0 ? SOURCE_ORDER.length : i;
};

/** Main's rules, applied again: why a row starts unticked, or null when it starts ticked. */
export function untickedBecause(row: ImportRow, byId: ReadonlyMap<string, ImportRow>): 'deleted' | 'archived' | 'untracked' | 'project_unticked' | 'unchecked' | null {
  if (row.reason === 'deleted') return 'deleted';
  if (row.reason === 'archived') return 'archived';
  if (row.untracked || row.source === 'disk') return 'untracked';
  if (!row.checked) return 'unchecked';
  if (row.kind === 'workspace' && row.project) {
    const p = byId.get(row.project);
    // Saving a workspace brings its project along, so one under a project
    // that starts unticked starts unticked too.
    if (p && untickedBecause(p, byId) !== null) return 'project_unticked';
  }
  return null;
}

/** The row ids that start ticked (CR76: disk-only, deleted and archived rows don't). */
export function defaultTicks(rows: readonly ImportRow[]): Set<string> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return new Set(rows.filter((r) => untickedBecause(r, byId) === null).map((r) => r.id));
}

/**
 * One tick or untick. Main posts a ticked workspace's project with it
 * (importer/preview.ts commitBody), so ticking a workspace ticks its
 * project, and unticking a project unticks its workspaces: what the sheet
 * shows ticked is exactly what is saved.
 */
export function toggle(ticked: ReadonlySet<string>, rows: readonly ImportRow[], id: string, on: boolean): Set<string> {
  const next = new Set(ticked);
  const row = rows.find((r) => r.id === id);
  if (!row) return next;
  if (on) {
    next.add(id);
    if (row.kind === 'workspace' && row.project && rows.some((r) => r.id === row.project)) next.add(row.project);
  } else {
    next.delete(id);
    if (row.kind === 'project') for (const r of rows) if (r.kind === 'workspace' && r.project === id) next.delete(r.id);
  }
  return next;
}

/** The ids to commit: the ticked rows, in the preview's order, and nothing else. */
export function commitIds(rows: readonly ImportRow[], ticked: ReadonlySet<string>): string[] {
  return rows.filter((r) => ticked.has(r.id)).map((r) => r.id);
}

export interface WorkspaceItem {
  row: ImportRow;
  /** The project's name, from whichever source found the project. */
  projectLabel: string | null;
}

export interface SourceGroup {
  source: string;
  label: string;
  note: string | null;
  found: { projects: number; workspaces: number; presets: number };
  skipped: number;
  projects: ImportRow[];
  workspaces: WorkspaceItem[];
  presets: ImportRow[];
}

/** Rows grouped by source, in K10's source order; a source with counts but no rows still appears. */
export function groupBySource(preview: ImportPreview, rows: readonly ImportRow[]): SourceGroup[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const names = new Set<string>([...preview.sources.map((s) => s.source), ...rows.map((r) => r.source)]);
  return [...names]
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((source) => {
      const s = preview.sources.find((x) => x.source === source);
      const mine = rows.filter((r) => r.source === source);
      return {
        source,
        label: sourceLabel(source),
        note: sourceNote(source),
        found: s?.found ?? { projects: 0, workspaces: 0, presets: 0 },
        skipped: s?.skipped.length ?? 0,
        projects: mine.filter((r) => r.kind === 'project'),
        workspaces: mine.filter((r) => r.kind === 'workspace').map((row) => ({ row, projectLabel: (row.project && byId.get(row.project)?.label) || null })),
        presets: mine.filter((r) => r.kind === 'preset'),
      };
    });
}

export interface SkipGroup {
  reason: ImportSkipReason;
  label: string;
  count: number;
  /** Per source, for the line under the reason. */
  bySource: { source: string; label: string; count: number }[];
}

/** Skipped findings grouped by reason, with their counts per source. */
export function skippedByReason(preview: ImportPreview): SkipGroup[] {
  const m = new Map<ImportSkipReason, Map<string, number>>();
  for (const s of preview.sources) {
    for (const k of s.skipped) {
      const per = m.get(k.reason) ?? new Map<string, number>();
      per.set(s.source, (per.get(s.source) ?? 0) + 1);
      m.set(k.reason, per);
    }
  }
  return [...m.entries()]
    .sort(([a], [b]) => REASON_ORDER.indexOf(a) - REASON_ORDER.indexOf(b))
    .map(([reason, per]) => ({
      reason,
      label: REASON_LABEL[reason] ?? reason,
      count: [...per.values()].reduce((a, b) => a + b, 0),
      bySource: [...per.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([source, count]) => ({ source, label: sourceLabel(source), count })),
    }));
}

/** Projects whose repo config holds scripts: listed, never run on import. */
export function projectsWithScripts(rows: readonly ImportRow[]): ImportRow[] {
  return rows.filter((r) => r.kind === 'project' && (r.commands?.length ?? 0) > 0);
}

/**
 * What the preview amounts to:
 * - rows: something to tick;
 * - refused: no rows, and every skip is the read guard refusing a file;
 * - nothing: no rows (perhaps a few skipped findings).
 */
export function previewState(preview: ImportPreview, rows: readonly ImportRow[]): 'rows' | 'refused' | 'nothing' {
  if (rows.length > 0) return 'rows';
  const skips = preview.sources.flatMap((s) => s.skipped.map((k) => k.reason));
  if (skips.length > 0 && skips.every((r) => REFUSALS.has(r))) return 'refused';
  return 'nothing';
}

const NOUN: Record<string, [string, string]> = {
  projects: ['project', 'projects'],
  workspaces: ['workspace', 'workspaces'],
  presets: ['agent preset', 'agent presets'],
  rows: ['row', 'rows'],
};

export function plural(n: number, key: string): string {
  const [one, many] = NOUN[key] ?? [key, key];
  return `${n} ${n === 1 ? one : many}`;
}

/** "2 projects, 3 workspaces" from a count per kind; zero counts left out; "nothing" when all are zero. */
export function countLine(counts: Record<string, number> | undefined): string {
  const parts = ['projects', 'workspaces', 'presets', ...Object.keys(counts ?? {}).filter((k) => !['projects', 'workspaces', 'presets'].includes(k))]
    .filter((k) => (counts?.[k] ?? 0) > 0)
    .map((k) => plural(counts![k]!, k));
  return parts.length ? parts.join(', ') : 'nothing';
}

/**
 * Electron prefixes a main-side error with the channel
 * ("Error invoking remote method 'fos:import:preview': Error: ..."); the
 * sheet shows main's own sentence.
 */
export function mainMessage(e: unknown, fallback: string): string {
  const raw = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  const msg = raw.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(Error:\s*)+/, '').trim();
  return msg || fallback;
}
