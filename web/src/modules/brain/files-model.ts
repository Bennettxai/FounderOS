import type { TreeNode } from '@/components/ui/file-tree';
import type { BrainFile, BrainNode, BrainStats, Ingest } from './api';

/**
 * The Files tab's pure helpers (M07 §3.3): the OE node forest from its flat
 * list (parent_id), a node's files as tree nodes, and the honest wording of
 * a count whose read failed.
 */

/** Build the node forest. A node whose parent isn't in the list is a root; cycles can't loop. */
export function buildForest(nodes: readonly BrainNode[]): TreeNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map<string, BrainNode[]>();
  const roots: BrainNode[] = [];
  for (const n of nodes) {
    const p = n.parent_id && n.parent_id !== n.id && byId.has(n.parent_id) ? n.parent_id : null;
    if (p) kids.set(p, [...(kids.get(p) ?? []), n]);
    else roots.push(n);
  }
  const seen = new Set<string>();
  const toTree = (n: BrainNode): TreeNode => {
    seen.add(n.id);
    const children = (kids.get(n.id) ?? []).filter((c) => !seen.has(c.id)).sort(byName).map(toTree);
    return { id: n.id, name: n.name || n.slug, kind: 'folder', children, badge: n.signal_count };
  };
  return roots.sort(byName).map(toTree);
}

function byName(a: BrainNode, b: BrainNode): number {
  return (a.name || a.slug).localeCompare(b.name || b.slug);
}

/** The slug of a node id in the list. */
export function slugOf(nodes: readonly BrainNode[], id: string | null): string | null {
  return nodes.find((n) => n.id === id)?.slug ?? null;
}

/** A node's files as tree nodes (directories as folders), keyed by path. */
export function fileTree(files: readonly BrainFile[]): TreeNode[] {
  return files.map((f) => ({
    id: f.path,
    name: f.name,
    kind: f.is_dir ? 'folder' : 'file',
    children: f.children?.length ? fileTree(f.children) : f.is_dir ? [] : undefined,
  }));
}

/** Find a file by path in a (nested) list. */
export function findFile(files: readonly BrainFile[], path: string): BrainFile | null {
  for (const f of files) {
    if (f.path === path) return f;
    const inner = f.children ? findFile(f.children, path) : null;
    if (inner) return inner;
  }
  return null;
}

/** The six counts, in reading order, with their labels. */
export const STAT_ROWS: { key: keyof BrainStats; label: string }[] = [
  { key: 'signals', label: 'Signals' },
  { key: 'contexts', label: 'Contexts' },
  { key: 'entities', label: 'Entities' },
  { key: 'edges', label: 'Edges' },
  { key: 'memories', label: 'Memories' },
  { key: 'claims_pending', label: 'Claims awaiting review' },
];

/** A count's source line: "Not reported" when its read failed (never 0). */
export function countSource(v: number | null | undefined): string {
  return v === null || v === undefined ? 'Not reported' : 'from the brain';
}

/** The brain is empty: no signals, no nodes with signals, nothing added yet. */
export function isEmptyBrain(stats: BrainStats | undefined, nodes: readonly BrainNode[] | undefined, ingests: readonly Ingest[] | undefined): boolean {
  if (!stats || stats.signals === null || stats.signals > 0) return false;
  if ((nodes ?? []).some((n) => n.signal_count > 0)) return false;
  return (ingests ?? []).length === 0;
}

/** The last five ingests for screen context. */
export function recentIngests(ingests: readonly Ingest[] | undefined): string {
  const rows = (ingests ?? []).slice(0, 5);
  return rows.length ? rows.map((r) => `${r.title} (${r.kind}, ${r.status}${r.error_message ? `: ${r.error_message}` : ''})`).join('; ') : 'none';
}

/**
 * The nodes of one mapped subtree (W06-31): the node with this slug and every
 * node below it. An unknown slug gives none.
 */
export function subtreeNodes(nodes: readonly BrainNode[], rootSlug: string): BrainNode[] {
  const root = nodes.find((n) => n.slug === rootSlug);
  if (!root) return [];
  const kids = new Map<string, BrainNode[]>();
  for (const n of nodes) if (n.parent_id && n.parent_id !== n.id) kids.set(n.parent_id, [...(kids.get(n.parent_id) ?? []), n]);
  const out: BrainNode[] = [];
  const seen = new Set<string>();
  const walk = (n: BrainNode) => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    out.push({ ...n, parent_id: n.id === root.id ? null : n.parent_id });
    for (const c of kids.get(n.id) ?? []) walk(c);
  };
  walk(root);
  return out;
}
