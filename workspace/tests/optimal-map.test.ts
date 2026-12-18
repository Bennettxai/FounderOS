import { expect, test } from 'vitest';
import type { Fetcher } from '../src/main/backend';
import { fetchOptimalMap } from '../src/main/optimal-map';
import { OptimalMapResultSchema } from '../src/shared/optimal-map';
import { smokeOptimalMap } from '../src/main/smoke-space';

test('the packaged smoke profile gets a linked fixture without reading local workspaces', async () => {
  const result = OptimalMapResultSchema.parse(await smokeOptimalMap());
  expect(result.ok && result.workspaces[0]?.nodes[0]?.title).toBe('Release brief');
  expect(result.ok && result.workspaces[0]?.edges.length).toBeGreaterThan(0);
  if (!result.ok) throw new Error(result.error);
  expect(result.workspaces.flatMap(w => w.nodes).length).toBeGreaterThan(3800);
  expect(OptimalMapResultSchema.safeParse(result).success).toBe(true);
});

const base = 'http://127.0.0.1:4200/api/';
const listed = base + 'workspaces?status=active&limit=50';
const workspace = { id: 'default:team', name: 'Team', status: 'active' };
const contexts = [
  { id: 'private-1', node: 'client-work', title: 'Review', uri: 'private', l0_abstract: 'private' },
  { id: 'private-2', node: 'planning', title: 'Build', body: 'private' },
];
const edge = { source: 'private-2', target: 'private-1', relation: 'private' };
const graph = { contexts, edges: [edge] };

function api(workspaces: unknown[], routes: Record<string, unknown>, calls: string[] = []): Fetcher {
  return async (url, init) => {
    calls.push(url);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit', headers: { accept: 'application/json' } });
    const data = url === listed ? { workspaces } : routes[url];
    if (!data) throw new Error('private');
    return { ok: true, status: 200, json: async () => data };
  };
}

test('reads only active datasets on loopback and sends scoped labels and genuine links without private fields', async () => {
  const calls: string[] = [];
  const url = base + 'graph?workspace=default%3Ateam';
  const result = await fetchOptimalMap(api([
    { id: 'default' }, { id: 'old', status: 'inactive' }, workspace,
  ], { [url]: { contexts, edges: [edge, edge, { ...edge, target: 'missing' }, { ...edge, target: edge.source }] } }, calls));
  expect(calls).toEqual([listed, url]);
  expect(result.ok && !result.partial).toBe(true);
  if (!result.ok) throw new Error(result.error);
  expect(OptimalMapResultSchema.parse(result)).toEqual(result);
  expect(JSON.stringify(result)).not.toContain('private');
  const group = result.workspaces[0]!;
  expect(group).toMatchObject({ name: 'Team', total: 2 });
  expect(group.nodes).toContainEqual(expect.objectContaining({ title: 'Review', folder: 'Client Work' }));
  expect(group.edges).toEqual([{
    source: group.nodes.find(n => n.title === 'Build')!.id,
    target: group.nodes.find(n => n.title === 'Review')!.id,
  }]);
  expect(OptimalMapResultSchema.safeParse({ ...result, workspaces: [{ ...group, body: 'private' }] }).success).toBe(false);
});

test.each([
  { count: 2_000, visible: 2_001, partial: false },
  { count: 5_000, visible: 4_998, partial: true },
])('keeps small workspaces and connected contexts with $count leaves, flagging only truncated results', async ({ count, visible, partial }) => {
  const leaves = Array.from({ length: count }, (_, i) => ({ id: 'leaf' + i, node: 'team', title: 'Leaf ' + i }));
  const result = await fetchOptimalMap(api([workspace, { id: 'small', name: 'Small' }], {
    [base + 'graph?workspace=default%3Ateam']: {
      contexts: [...leaves, contexts[0]], edges: leaves.map(leaf => ({ source: leaf.id, target: 'private-1' })),
    },
    [base + 'graph?workspace=small']: graph,
  }));
  if (!result.ok) throw new Error(result.error);
  expect(result.partial).toBe(partial);
  const [large, small] = result.workspaces;
  expect(large!.total).toBe(count + 1);
  expect(large!.nodes).toHaveLength(visible);
  expect(large!.nodes[0]!.title).toBe('Review');
  expect(large!.edges).toHaveLength(visible - 1);
  expect(small!.nodes).toHaveLength(2);
  const ids = result.workspaces.flatMap(w => w.nodes.map(n => n.id));
  expect(new Set(ids).size).toBe(visible + 2);
  if (partial) expect(OptimalMapResultSchema.safeParse({ ...result, workspaces: [large, small, small] }).success).toBe(false);
  for (const w of result.workspaces) {
    const local = new Set(w.nodes.map(n => n.id));
    expect(w.edges.every(e => local.has(e.source) && local.has(e.target))).toBe(true);
  }
});

test('caps links across workspaces and flags even an edge-only truncation', async () => {
  const nodes = Array.from({ length: 300 }, (_, i) => ({ id: String(i), node: 'team' }));
  const edges = nodes.flatMap(({ id }, i) =>
    Array.from({ length: 100 }, (_, j) => ({ source: id, target: String((i + j + 1) % 300) })));
  const result = await fetchOptimalMap(api([workspace, { id: 'small' }], {
    [base + 'graph?workspace=default%3Ateam']: { contexts: nodes, edges },
    [base + 'graph?workspace=small']: graph,
  }));
  if (!result.ok) throw new Error(result.error);
  expect(result.partial).toBe(true);
  expect(result.workspaces.map(w => w.edges.length)).toEqual([29_999, 1]);
  expect(OptimalMapResultSchema.safeParse({ ...result, workspaces: [...result.workspaces, result.workspaces[1]] }).success).toBe(false);
});

test('keeps the engine total when a workspace response is paginated', async () => {
  const result = await fetchOptimalMap(api([workspace], {
    [base + 'graph?workspace=default%3Ateam']: { ...graph, pagination: { total: 80, has_more: true } },
  }));
  expect(result).toMatchObject({ ok: true, partial: true, workspaces: [{ total: 80 }] });
});

test('flags a paginated workspace directory even if all visible workspaces loaded', async () => {
  const result = await fetchOptimalMap(async url => ({
    ok: true, status: 200,
    json: async () => url === listed ? { workspaces: [workspace], pagination: { has_more: true } } : graph,
  }));
  expect(result).toMatchObject({ ok: true, partial: true, workspaces: [{ total: 2 }] });
});

test('sends only valid modification timestamps without dropping contexts with malformed metadata', async () => {
  const stamp = '2026-11-02T04:00:00.123456Z';
  const result = await fetchOptimalMap(api([workspace], {
    [base + 'graph?workspace=default%3Ateam']: {
      contexts: [{ ...contexts[0], modified_at: stamp }, { ...contexts[1], modified_at: 'private' }], edges: [],
    },
  }));
  if (!result.ok) throw new Error(result.error);
  expect(result.workspaces[0]!.nodes.map(n => n.modifiedAt)).toEqual([stamp, undefined]);
  expect(JSON.stringify(result)).not.toContain('private');
});

test('labels engine contexts and preserves only known relation kinds', async () => {
  const result = await fetchOptimalMap(api([workspace], {
    [base + 'graph?workspace=default%3Ateam']: {
      contexts,
      edges: [
        { ...edge, relation: 'shared_entity' },
        { source: edge.target, target: edge.source, relation: 'cross_ref' },
      ],
    },
  }));
  expect(result).toMatchObject({ ok: true, workspaces: [{
    source: 'engine', nodes: [{ kind: 'context' }, { kind: 'context' }],
    edges: [{ kind: 'shared_entity' }, { kind: 'cross_ref' }],
  }] });
});

const tree = {
  ok: true, partial: true, fetchedAt: '2026-11-02T04:00:00Z', warnings: ['One folder unavailable'],
  workspaces: [{
    source: 'company', name: 'Company', total: 2,
    nodes: [
      { id: 'a', title: 'Team', folder: 'Team', kind: 'folder', path: 'Team' },
      { id: 'b', title: 'People', folder: 'Team', kind: 'markdown', path: 'Team/People.md' },
    ],
    edges: [{ source: 'a', target: 'b', kind: 'contains' }],
  }],
};

test('accepts source trees and rejects unsafe paths, warnings and unknown kinds at IPC', () => {
  expect(OptimalMapResultSchema.parse(tree)).toEqual(tree);
  const group = tree.workspaces[0]!;
  for (const path of ['/home/user', 'A/../B', './Team', 'C:\\home', 'Team/.env', 'a//b', 'a\nb', 'token=private', 'a'.repeat(1025)]) {
    const bad = { ...group, nodes: [{ ...group.nodes[0], path }] };
    expect(OptimalMapResultSchema.safeParse({ ...tree, workspaces: [bad] }).success).toBe(false);
  }
  for (const warnings of [['token=private'], ['/Users/user'], ['a'.repeat(161)], Array(51).fill('many')]) {
    expect(OptimalMapResultSchema.safeParse({ ...tree, warnings }).success).toBe(false);
  }
  const unknown = { ...group, edges: [{ ...group.edges[0], kind: 'private' }] };
  expect(OptimalMapResultSchema.safeParse({ ...tree, workspaces: [unknown] }).success).toBe(false);
});

test('large knowledge trees can exceed the engine snapshot limits', () => {
  const nodes = Array.from({ length: 50_001 }, (_, i) => ({ id: String(i), title: 'Page', folder: 'Team' }));
  const edges = nodes.flatMap(({ id }, i) => [1, 2].map(offset => ({ source: id, target: String((i + offset) % nodes.length) })));
  const group = { source: 'knowledge', name: 'Knowledge', total: nodes.length, nodes, edges };
  expect(OptimalMapResultSchema.safeParse({ ...tree, workspaces: [group] }).success).toBe(true);
});

test('isolates failed workspace reads and distinguishes unavailable data from empty results', async () => {
  const partial = await fetchOptimalMap(api([workspace, { id: 'down' }, { id: 'broken' }], {
    [base + 'graph?workspace=default%3Ateam']: graph,
    [base + 'graph?workspace=broken']: { contexts: 'private' },
  }));
  expect(partial).toMatchObject({ ok: true, partial: true, workspaces: [{ total: 2 }] });
  expect(await fetchOptimalMap(api([{ id: 'default' }], {}))).toMatchObject({ ok: true, partial: false, workspaces: [] });
  for (const fetcher of [api([workspace], {}), async () => { throw new Error('private'); }]) {
    const failure = await fetchOptimalMap(fetcher);
    expect(failure).toMatchObject({ ok: false, error: expect.any(String) });
    expect(JSON.stringify(failure)).not.toContain('private');
  }
});

test('keeps dates and omits telephone numbers from context metadata', async () => {
  const result = await fetchOptimalMap(api([workspace], {
    [base + 'graph?workspace=default%3Ateam']: {
      contexts: [{id:'a', title:'2026-12-16 Roadmap', node:'Mobile +1 (555) 123-4567'}], edges: [],
    },
  }));
  expect(JSON.stringify(result)).toContain('2026-12-16');
  expect(JSON.stringify(result)).not.toContain('123-4567');
  if (!result.ok) throw new Error(result.error);
  result.workspaces[0]!.nodes[0]!.title = 'Call +1 (555) 123-4567';
  expect(OptimalMapResultSchema.safeParse(result).success).toBe(false);
});

test('redacts credential-like labels and keeps unnamed contexts without inventing titles', async () => {
  const result = await fetchOptimalMap(api([{ ...workspace, name: 'private@example.com' }], {
    [base + 'graph?workspace=default%3Ateam']: {
      contexts: [{ id: 'x', node: 'sk-private', title: 'token=private' }, { id: 'y', node: 'sales' }], edges: [],
    },
  }));
  expect(result).toMatchObject({ ok: true, workspaces: [{ total: 2, edges: [] }] });
  expect(JSON.stringify(result)).not.toContain('private');
});

test('repeated workspace entries cannot duplicate a node and ambiguous context IDs cannot redirect a link', async () => {
  const result = await fetchOptimalMap(api([workspace, workspace, { id: 'ambiguous' }], {
    [base + 'graph?workspace=default%3Ateam']: graph,
    [base + 'graph?workspace=ambiguous']: {
      contexts: [...contexts, { ...contexts[0], title: 'Unrelated' }], edges: [edge],
    },
  }));
  expect(result).toMatchObject({ ok: true, partial: true, workspaces: [{ name: 'Team', total: 2 }] });
});

test('uses the actual genre for untitled signals and clears file IDs from generated titles', async () => {
  const result = await fetchOptimalMap(api([workspace], {
    [base + 'graph?workspace=default%3Ateam']: {
      contexts: [
        { id: 'x', node: 'sales', title: 'Untitled', genre: 'customer-call' },
        { id: 'y', node: 'notes', title: 'review meeting 2b3d6431' },
      ], edges: [],
    },
  }));
  expect(result).toMatchObject({ ok: true, workspaces: [{ nodes: [
    { title: 'Customer Call (untitled)' }, { title: 'Review Meeting' },
  ] }] });
});
