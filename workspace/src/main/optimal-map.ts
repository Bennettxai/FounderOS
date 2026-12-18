import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  MAX_ENGINE_EDGES, MAX_ENGINE_NODES, optimalLabel, OptimalMapResultSchema, OptimalModifiedAtSchema,
  type OptimalMapResult, type OptimalWorkspace,
} from '../shared/optimal-map';
import { getJson, type Fetcher } from './backend';

const base = 'http://127.0.0.1:4200/api/';
const id = z.string().min(1).max(512);
const workspace = z.object({ id, name: z.string().optional(), slug: z.string().optional(), status: z.string().optional() });
const pagination = z.object({ total: z.int().nonnegative().optional(), has_more: z.boolean().optional() }).optional();
const directory = z.object({ workspaces: z.array(workspace).max(50), pagination });
const graph = z.object({
  pagination,
  contexts: z.array(z.object({
    id, node: z.string(), title: z.string().nullish(), genre: z.string().nullish(),
    modified_at: OptimalModifiedAtSchema.catch(undefined),
  })).max(2 * MAX_ENGINE_NODES).refine(rows => new Set(rows.map(c => c.id)).size === rows.length),
  edges: z.array(z.object({
    source: id, target: id, relation: z.enum(['shared_entity', 'cross_ref']).optional().catch(undefined),
  })).max(2 * MAX_ENGINE_EDGES),
});

// Smaller workspaces get their full share before the rest split the remaining capacity.
function shares(counts: number[], available: number) {
  const order = counts.map((count, i) => ({ count, i })).sort((a, b) => a.count - b.count);
  const limits: number[] = [];
  for (const [index, { count, i }] of order.entries()) {
    const limit = Math.min(count, Math.floor(available / (order.length - index)));
    limits[i] = limit;
    available -= limit;
  }
  return limits;
}

function label(value: string, fallback: string) {
  const safe = optimalLabel(value, fallback).replace(/agency[\s_-]+accelerants?/gi, 'FounderOS (legacy)').slice(0, 160);
  if (!safe) return fallback;
  return /^[a-z0-9 _-]+$/.test(safe)
    ? safe.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, c => c.toUpperCase()) : safe;
}

function overview(w: z.infer<typeof workspace>, data: z.infer<typeof graph>, limit: number): OptimalWorkspace {
  const degree = new Map(data.contexts.map(c => [c.id, 0]));
  const unique = new Map<string, typeof data.edges[number]>();
  for (const edge of data.edges) {
    const { source, target } = edge;
    if (source === target || !degree.has(source) || !degree.has(target)) continue;
    const key = JSON.stringify([source, target]);
    if (unique.has(key)) continue;
    unique.set(key, edge);
    degree.set(source, degree.get(source)! + 1);
    degree.set(target, degree.get(target)! + 1);
  }
  const visible = new Map<string, string>();
  const nodes = data.contexts.sort((a, b) => degree.get(b.id)! - degree.get(a.id)!).slice(0, limit).map(c => {
    const key = createHash('sha256').update(JSON.stringify([w.id, c.id])).digest('hex');
    visible.set(c.id, key);
    const raw = c.title?.trim().replace(/\s+(?=[0-9a-f]*\d)[0-9a-f]{8,}$/i, '');
    const title = raw && !/^untitled$/i.test(raw) ? label(raw, 'Untitled')
      : label(c.genre ?? '', 'Signal').slice(0, 140) + ' (untitled)';
    return { id: key, title, folder: label(c.node, 'Unclassified'), modifiedAt: c.modified_at, kind: 'context' as const };
  });
  const edges = [];
  for (const link of unique.values()) {
    const source = visible.get(link.source);
    const target = visible.get(link.target);
    if (source && target) edges.push({ source, target, kind: link.relation });
  }
  const total = Math.max(data.contexts.length, data.pagination?.total ?? 0);
  return { name: label(w.name || w.slug || '', 'Workspace'), source: 'engine', nodes, edges, total };
}

export async function fetchOptimalMap(fetcher: Fetcher): Promise<OptimalMapResult> {
  const local: Fetcher = (url, init) => {
    const options = { ...init, redirect: 'error', credentials: 'omit' } as const;
    return fetcher(url, options);
  };
  const unavailable = { ok: false, error: 'Local Optimal Engine unavailable.' } as const;
  try {
    const list = directory.parse(await getJson(local, base + 'workspaces?status=active&limit=50', 5000));
    const real = list.workspaces.filter(w => w.id !== 'default' && (w.status === undefined || w.status === 'active'));
    const active = [...new Map(real.map(w => [w.id, w])).values()];
    const results = await Promise.allSettled(active.map(async w => {
      const data = graph.parse(await getJson(local, base + 'graph?' + new URLSearchParams({ workspace: w.id }), 5000));
      return { w, data };
    }));
    const groups = results.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
    if (active.length && !groups.length) return unavailable;

    const nodeLimits = shares(groups.map(g => g.data.contexts.length), MAX_ENGINE_NODES);
    const workspaces = groups.map(({ w, data }, i) => overview(w, data, nodeLimits[i]!));
    const edgeLimits = shares(workspaces.map(w => w.edges.length), MAX_ENGINE_EDGES);
    let partial = groups.length !== active.length || !!list.pagination?.has_more
      || (list.pagination?.total ?? 0) > list.workspaces.length;
    for (const [i, w] of workspaces.entries()) {
      if (groups[i]!.data.pagination?.has_more || w.nodes.length < w.total || w.edges.length > edgeLimits[i]!) partial = true;
      w.edges.length = edgeLimits[i]!;
    }
    return OptimalMapResultSchema.parse({ ok: true, fetchedAt: new Date().toISOString(), partial, workspaces });
  } catch { return unavailable; }
}
