import type { Manifest, ModuleWindow } from './api';

/**
 * The Apps drawer's model (P-apps.md §3), pure so it is tested without a
 * DOM: the rows in 2.1's sidebar order (the registry serves them in that
 * order), grouped as the 2.1 sidebar was, then "Coming later" with the two
 * reserved kinds (D52, Q-P-7). States come from the registry's `available`,
 * never guessed here.
 */

export type RowState = 'yes' | 'needs_setup' | 'reserved';

/** One page a row can open as a canvas window. */
export type WindowTarget = {
  /** K2 kind: "module" for a module page, or the native kind (agent_chat, brain, agents). */
  kind: string;
  page: string;
  title: string;
  /** The path a module page opens on; null for a native kind. */
  path: string | null;
  default: { w: number; h: number };
  min: { w: number; h: number } | null;
};

export type AppRow = {
  id: string;
  name: string;
  icon: string;
  group: string | null;
  state: RowState;
  /** The first route (Open as a page); null for a launcher or a reserved row. */
  href: string | null;
  /** A launcher (desktop, canopy) opens its own window instead of a route. */
  launch: string | null;
  windows: WindowTarget[];
  /** Route and window titles, for search. */
  titles: string[];
  /** The connection slug a needs_setup row's Set up link points at. */
  setupSlug: string | null;
  /** A reserved row's plain line. */
  line?: string;
};

export type RowGroup = { label: string | null; rows: AppRow[] };

export const COMING_LATER = 'Coming later';

/** The reserved kinds, shown disabled under Coming later (§9). */
export const RESERVED_ROWS: AppRow[] = [
  {
    id: 'whatsapp',
    name: 'WhatsApp chats',
    icon: 'message-circle',
    group: COMING_LATER,
    state: 'reserved',
    href: null,
    launch: null,
    windows: [],
    titles: [],
    setupSlug: null,
    line: 'WhatsApp chats in a window are being researched.',
  },
  {
    id: 'user_module',
    name: 'Your own modules',
    icon: 'blocks',
    group: COMING_LATER,
    state: 'reserved',
    href: null,
    launch: null,
    windows: [],
    titles: [],
    setupSlug: null,
    line: 'Modules you add yourself are being researched.',
  },
];

/**
 * Which connection a needs_setup module's Set up link names. The registry
 * keeps the slugs server-side (x_fos.setup is stripped), so the drawer uses
 * the module's primary connection; Open still works and the page shows its
 * own Not configured state (§3).
 */
export const SETUP_SLUG: Record<string, string> = {
  contentlab: 'contentlab',
  compute: 'miosa',
  brain: 'optimalengine',
  chat: 'llm',
  agents: 'llm',
  studio: 'llm',
};

function hasParams(path: string): boolean {
  return /\$[A-Za-z]/.test(path);
}

/**
 * The path a module window page opens on: the route whose last segment is
 * the page id (/studio/queue for studio:queue), else the module's first
 * route (/studio for studio:chat, /funnel for funnel:overview).
 */
export function windowPath(m: Pick<Manifest, 'routes'>, w: Pick<ModuleWindow, 'page'>): string | null {
  const plain = m.routes.filter((r) => !hasParams(r.path));
  return plain.find((r) => r.path.split('/').pop() === w.page)?.path ?? plain[0]?.path ?? null;
}

export function toRow(m: Manifest): AppRow {
  const windows: WindowTarget[] = m.windows.map((w) => ({
    kind: w.kind,
    page: w.page,
    title: w.title,
    path: w.kind === 'module' ? windowPath(m, w) : null,
    default: { w: w.default.w, h: w.default.h },
    min: w.min ? { w: w.min.w, h: w.min.h } : null,
  }));
  const state = (m.available as RowState) ?? 'yes';
  return {
    id: m.id,
    name: m.name,
    icon: m.icon,
    group: m.group ?? null,
    state,
    href: state === 'reserved' || m.launch ? null : (m.routes[0]?.path ?? null),
    launch: m.launch ?? null,
    windows: state === 'reserved' ? [] : windows,
    titles: [...m.routes.map((r) => r.title), ...m.windows.map((w) => w.title)],
    setupSlug: state === 'needs_setup' ? (SETUP_SLUG[m.id] ?? null) : null,
  };
}

/** The rows in drawer order: the registry's order, then the reserved rows. */
export function rowsOf(modules: readonly Manifest[]): AppRow[] {
  return [...modules.map(toRow), ...RESERVED_ROWS];
}

/** Consecutive rows with one group label, as the 2.1 sidebar grouped them. */
export function groupRows(rows: readonly AppRow[]): RowGroup[] {
  const out: RowGroup[] = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && last.label === r.group) last.rows.push(r);
    else out.push({ label: r.group, rows: [r] });
  }
  return out;
}

/** The pages a row opens as windows from the drawer, in manifest order. */
export function openableWindows(r: AppRow): WindowTarget[] {
  return r.state === 'reserved' ? [] : r.windows.filter(opensDirectly);
}

/** A row can open as a window (and so be dragged onto the canvas). */
export function canWindow(r: AppRow): boolean {
  return openableWindows(r).length > 0;
}

/** A row can be pinned to the rail. */
export function canPin(r: AppRow): boolean {
  return r.state !== 'reserved';
}

/** The window a row's plain "Open as window" (or a drag) opens: the first page. */
export function primaryWindow(r: AppRow): WindowTarget | null {
  return openableWindows(r)[0] ?? null;
}

export type WindowSpec = { kind: string; ref: { type: string; id: string } | null; props: Record<string, unknown>; title: string };

/**
 * The K1 ref and props a window target opens with. A module page is K2's
 * module kind: ref {module_page, "<module>:<page>"}, props {path} (CP-P3).
 * The Brain and Agents windows are workspace-wide, so their ref id is the
 * workspace (as the K1 fixtures show). Null for agent_chat, which needs a
 * thread: the drawer opens the Chat page for it instead.
 */
export function windowSpec(r: Pick<AppRow, 'id'>, w: WindowTarget, workspaceId: string | null): WindowSpec | null {
  if (w.kind === 'module') {
    return { kind: 'module', ref: { type: 'module_page', id: `${r.id}:${w.page}` }, props: { path: w.path ?? '/' }, title: w.title };
  }
  if (!workspaceId) return null;
  if (w.kind === 'brain') return { kind: 'brain', ref: { type: 'brain', id: workspaceId }, props: { level: 'dial' }, title: w.title };
  if (w.kind === 'agents') return { kind: 'agents', ref: { type: 'agents', id: workspaceId }, props: {}, title: w.title };
  return null;
}

/** Native kinds the drawer can open directly (agent_chat needs a thread, so Chat opens as a page). */
export function opensDirectly(w: WindowTarget): boolean {
  return w.kind === 'module' || w.kind === 'brain' || w.kind === 'agents';
}
