import { z } from 'zod';
import { usageLabel } from './usage-label';
import { WORKSPACE_ID_RE } from './ids';

export const MAX_ENGINE_NODES = 5_000;
export const MAX_ENGINE_EDGES = 30_000;
export const MAX_MAP_NODES = 100_000;
export const MAX_MAP_EDGES = 250_000;
export const OptimalModifiedAtSchema = z.iso.datetime().max(27).optional();

export function optimalLabel(value: string, fallback: string) {
  if (/[\p{Cf}]|(?:token|password|secret|api[-_ ]?key|auth)\s*[:=]/iu.test(value)) return fallback;
  // Match contact numbers without hiding the date prefix on daily notes.
  if (/\+\d(?:[ .()-]*\d){7,14}|\d{10}|\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}/.test(value)) return fallback;
  return usageLabel(value, fallback);
}

export const OptimalPathSchema = z.string().min(1).max(1024).refine(path =>
  !/^(?:~|[a-z]:)/i.test(path) && path.split('/').every(part =>
    !/^(?:\.{1,2}|\.env(?:\..*)?)$/i.test(part) && !!optimalLabel(part, '')));

const label = z.string().min(1).max(160).refine(value => !!optimalLabel(value, ''));
const id = z.string().min(1).max(64);
const node = z.strictObject({
  id, title: label, folder: label, modifiedAt: OptimalModifiedAtSchema, path: OptimalPathSchema.optional(),
  agentId: z.string().regex(WORKSPACE_ID_RE).optional(),
  kind: z.enum(['folder', 'document', 'markdown', 'file', 'person', 'team', 'agent', 'tool', 'offer',
    'task', 'branch', 'repository', 'workspace', 'context']).optional(),
});
const edge = z.strictObject({
  source: id, target: id,
  kind: z.enum(['contains', 'links', 'uses', 'reports', 'member', 'does', 'sop', 'pillar', 'shared_entity', 'cross_ref']).optional(),
});
const workspace = z.strictObject({
  name: label,
  source: z.enum(['engine', 'company', 'knowledge', 'repository', 'drive', 'organization', 'folder']).optional(),
  nodes: z.array(node).max(MAX_MAP_NODES),
  edges: z.array(edge).max(MAX_MAP_EDGES),
  total: z.int().nonnegative(),
});
export type OptimalWorkspace = z.infer<typeof workspace>;
export type OptimalNode = z.infer<typeof node>;

function fits(rows: OptimalWorkspace[], nodes: number, edges: number) {
  return rows.reduce((n, w) => n + w.nodes.length, 0) <= nodes && rows.reduce((n, w) => n + w.edges.length, 0) <= edges;
}

export const OptimalMapResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true), fetchedAt: z.iso.datetime(), partial: z.boolean(),
    warnings: z.array(label).max(50).optional(),
    workspaces: z.array(workspace).max(256)
      .refine(rows => fits(rows, MAX_MAP_NODES, MAX_MAP_EDGES))
      .refine(rows => fits(rows.filter(w => w.source === 'engine'), MAX_ENGINE_NODES, MAX_ENGINE_EDGES)),
  }),
  z.strictObject({ ok: z.literal(false), error: label }),
]);
export type OptimalMapResult = z.infer<typeof OptimalMapResultSchema>;
