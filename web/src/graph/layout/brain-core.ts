/**
 * The core dive (spec/v2/workstreams/W06-brain.md §4.2 W06-15, §6.4 "Open
 * the core"). Pure and deterministic by id.
 *
 * At most 1,000 pages (highest degree first). The topology folders sit on a
 * ring at 0.55R, each with an angular share by its page count; its pages
 * spiral round it in a seeded sunflower (the seed is the folder id's hash),
 * highest degree innermost. A cluster never reaches past 0.95R. `related` and
 * `cites` edges between drawn pages are drawn at alpha 0.06 and lit on hover.
 * Pages fly out from the centre, delayed by distance (0 to 240 ms): the
 * delay is a fraction of 0.95R here, the engine scales it.
 */
import type { GraphNode, GraphPayload, Point, Size } from '../types';
import { fileRadius, stageR } from './brain-radial';
import { hash32 } from './knowledge';

export const CORE_PAGES_MAX = 1000;
export const FOLDER_RING = 0.55;
export const PAGE_LIMIT = 0.95;
export const CLUSTER_MAX = 0.38;
export const EDGE_ALPHA = 0.06;
export const ORG_DIM = 0.06;
const TAU = Math.PI * 2;
const START = -Math.PI / 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const UNFILED = 'kf:__unfiled';

export type CoreFolder = { id: string; label: string; x: number; y: number; r: number; angle: number; span: number; clusterR: number; count: number };
export type CorePage = { id: string; label: string; folder: string; x: number; y: number; r: number; degree: number; /** 0 at the centre to 1 at 0.95R. */ reach: number };
export type CoreLayout = {
  size: Size;
  centre: Point;
  R: number;
  folders: CoreFolder[];
  pages: CorePage[];
  edges: { source: string; target: string; kind: 'related' | 'cites' }[];
  pagesTotal: number;
};

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function brainCore(p: Pick<GraphPayload, 'nodes' | 'edges'>, size: Size): CoreLayout {
  const { R } = stageR(size);
  const centre = { x: size.w / 2, y: size.h / 2 };
  const allPages = p.nodes.filter((n) => n.kind === 'knowledge_page');
  const pages = [...allPages].sort((a, b) => num(b.data?.degree) - num(a.data?.degree) || cmp(a.id, b.id)).slice(0, CORE_PAGES_MAX);
  const folderNodes = p.nodes.filter((n) => n.kind === 'knowledge_folder').sort((a, b) => cmp(str(a.data?.slug) || a.label, str(b.data?.slug) || b.label) || cmp(a.id, b.id));
  const known = new Set(folderNodes.map((f) => f.id));
  const groups = new Map<string, GraphNode[]>(folderNodes.map((f) => [f.id, []]));
  for (const pg of pages) {
    const f = pg.parent_id && known.has(pg.parent_id) ? pg.parent_id : UNFILED;
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f)!.push(pg);
  }
  const order = [...folderNodes.map((f) => f.id), ...(groups.has(UNFILED) ? [UNFILED] : [])];
  const total = pages.length;
  const weights = order.map((id) => groups.get(id)!.length + Math.max(1, total * 0.02));
  const wsum = weights.reduce((a, b) => a + b, 0) || 1;

  const folders: CoreFolder[] = [];
  const out: CorePage[] = [];
  const ringR = FOLDER_RING * R;
  let start = START - (TAU * weights[0]) / wsum / 2;
  order.forEach((id, i) => {
    const span = (TAU * weights[i]) / wsum;
    const angle = start + span / 2;
    start += span;
    const members = groups.get(id)!.sort((a, b) => num(b.data?.degree) - num(a.data?.degree) || cmp(a.id, b.id));
    const n = members.length;
    // The cluster stays inside its share of the ring and inside 0.95R.
    const share = order.length > 1 ? ringR * Math.sin(Math.min(Math.PI / 2, span / 2)) * 0.92 : (PAGE_LIMIT - FOLDER_RING) * R;
    const clusterR = Math.max(2, Math.min(CLUSTER_MAX * R, (PAGE_LIMIT - FOLDER_RING) * R - 4.5, share, 0.75 * Math.sqrt(Math.max(1, n)) * 6));
    const hx = centre.x + ringR * Math.cos(angle);
    const hy = centre.y + ringR * Math.sin(angle);
    const f = folderNodes.find((x) => x.id === id);
    folders.push({ id, label: f?.label ?? 'Unfiled', x: hx, y: hy, r: Math.min(4, 2 + 0.3 * Math.log2(n + 1)), angle, span, clusterR, count: n });
    const seed = (hash32(id) / 4294967296) * TAU;
    // Spacing of a sunflower of n points in a disc of clusterR, for the glyph cap.
    const spacing = n > 1 ? clusterR * Math.sqrt(Math.PI / n) * 0.9 : Infinity;
    const rCap = Math.max(0.8, spacing * 0.42);
    members.forEach((pg, k) => {
      const rr = clusterR * Math.sqrt((k + 0.5) / Math.max(1, n));
      const a = seed + k * GOLDEN;
      const x = hx + rr * Math.cos(a);
      const y = hy + rr * Math.sin(a);
      const deg = num(pg.data?.degree);
      const reach = Math.min(1, Math.hypot(x - centre.x, y - centre.y) / (PAGE_LIMIT * R));
      out.push({ id: pg.id, label: pg.label, folder: id, x, y, r: Math.min(rCap, fileRadius(deg)), degree: deg, reach });
    });
  });

  const drawn = new Set(out.map((x) => x.id));
  const edges: CoreLayout['edges'] = [];
  for (const e of p.edges) {
    if ((e.kind === 'related' || e.kind === 'cites') && drawn.has(e.source) && drawn.has(e.target)) edges.push({ source: e.source, target: e.target, kind: e.kind });
  }
  edges.sort((a, b) => cmp(a.source, b.source) || cmp(a.target, b.target) || cmp(a.kind, b.kind));
  return { size, centre, R, folders, pages: out, edges, pagesTotal: allPages.length };
}
