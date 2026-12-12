import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ROUTES, expect, test, waitForScreen } from './fixtures';
import { EMPTY_FIXTURES, MOCK_MODULES, NO_EMPTY_FIXTURE, API_URL } from './mock-api';
import { LAYOUT_KEPT, LAYOUT_KEPT_EXCEPTIONS, regionId, settledKeptProblems } from './layout-kept';

/**
 * W11-20, W11-22, W11-23: the registry behind the layout-kept assertion
 * (honesty.spec.ts "layout kept") is complete, current and reasoned.
 */
const web = (rel: string) => fileURLToPath(new URL(`../../${rel}`, import.meta.url));

test('every route in ROUTES has a registry entry', () => {
  for (const r of ROUTES) expect(LAYOUT_KEPT[r.path], `${r.path} has no layout-kept entry`).toBeTruthy();
  for (const [path, entry] of Object.entries(LAYOUT_KEPT)) {
    expect(entry.owner, `${path} names its owner`).toMatch(/^W\d\d$/);
    if (entry.status === 'pending') {
      expect(entry.pending, `${path} is pending with a reason`).toBeTruthy();
      continue;
    }
    expect(entry.regions.length, `${path} lists its regions`).toBeGreaterThan(0);
    expect(new Set(entry.regions.map(regionId)).size, `${path} lists each region once`).toBe(entry.regions.length);
  }
});

// Every listed region exists in the ready run (sources live, the owner's ready mock).
for (const [path, entry] of Object.entries(LAYOUT_KEPT).filter(([, e]) => e.status === 'enforced')) {
  test.describe(`ready run ${path}`, () => {
    test.use({ apiOptions: { connections: 'live', ...(entry.ready ?? {}) } });
    test(`every listed region exists in the ready run: ${path}`, async ({ page }) => {
      await page.goto(entry.readyPath ?? path);
      await waitForScreen(page, 15_000);
      expect(await settledKeptProblems(page, entry, 'ready')).toEqual([]);
    });
  });
}

test.describe('empty mode', () => {
  test.use({ apiOptions: { data: 'empty' } });
  test('empty mode reaches every module mock', async ({ page, api }) => {
    expect(Object.keys(EMPTY_FIXTURES).sort()).toEqual([...MOCK_MODULES].sort());
    for (const [m, f] of Object.entries(EMPTY_FIXTURES)) if ('none' in f) expect(f.none, `${m} says why it has no empty fixture`).toMatch(/\w{3,}/);
    // Every module with rows of its own has a fixture; only those with none to empty may skip it.
    const without = Object.entries(EMPTY_FIXTURES).filter(([, f]) => 'none' in f).map(([m]) => m);
    expect(without.sort(), 'only modules with no rows of their own skip the fixture').toEqual([...NO_EMPTY_FIXTURE].sort());
    const withFixture = Object.entries(EMPTY_FIXTURES).filter(([, f]) => 'options' in f).map(([m]) => m);
    expect(api.state.data).toBe('empty');
    expect(api.state.emptyFixtures.sort()).toEqual(withFixture.sort());
    // Each fixture really serves zero rows with its sources live.
    await page.goto('/funnel');
    await waitForScreen(page);
    const read = (path: string) => page.evaluate(async (u) => (await fetch(u, { credentials: 'include', headers: { 'X-Workspace-ID': 'ws-e2e' } })).json(), `${API_URL}${path}`);
    const overview = await read('/api/v1/fos/funnel/overview');
    expect(overview.state).toBe('empty');
    expect(overview.cards.new_leads.count).toBe(0);
    expect(overview.sources.every((s: { state: string }) => s.state === 'live')).toBe(true);
    const status = await read('/api/v1/fos/funnel/status');
    expect(status.counts).toEqual({ push_now: 0, save_now: 0, journeys: 0, archive: 0 });
    // Agents (W05): only the built-in Conductor, nothing to review, a quiet team thread, the model live.
    const agents = await read('/api/v1/fos/agents');
    expect(agents.items.map((a: { builtin: boolean }) => a.builtin)).toEqual([true]);
    expect((await read('/api/v1/fos/agents/deliverables?status=all')).items).toEqual([]);
    expect((await read('/api/v1/fos/threads/team')).message_count).toBe(0);
    expect((await read('/api/v1/fos/threads/context')).model.state).toBe('live');
    // Brain (W06): the engine is live and holds no pages.
    const brain = await read('/api/v1/fos/graph?view=brain');
    expect(brain.meta.oe.state).toBe('live');
    expect(brain.nodes.filter((n: { kind: string }) => n.kind.startsWith('knowledge_'))).toEqual([]);
    expect(brain.meta.core.pages_total).toBe(0);
    expect(Object.values(brain.meta.stats).every((v) => v === 0)).toBe(true);
    expect((await read('/api/v1/fos/graph?view=brain_core')).nodes).toEqual([]);
    expect((await read('/api/v1/fos/brain/learned')).items).toEqual([]);
    // Blueprint (W08): a fresh install draws the workspace, this install and its database only.
    const bp = await read('/api/v1/fos/graph?view=blueprint');
    expect(bp.nodes.map((n: { kind: string }) => n.kind).sort()).toEqual(['computer', 'core', 'store']);
  });
});

test('exceptions are reasoned and current', () => {
  expect(LAYOUT_KEPT_EXCEPTIONS.length).toBeGreaterThan(0);
  for (const x of LAYOUT_KEPT_EXCEPTIONS) {
    expect(x.reason.trim().length, `${x.view} has a reason`).toBeGreaterThan(10);
    expect(existsSync(web(x.file)), `${x.view}: ${x.file} still exists`).toBe(true);
    expect(readFileSync(web(x.file), 'utf8').toLowerCase(), `${x.view}: ${x.file} still holds "${x.marker}"`).toContain(x.marker.toLowerCase());
    expect(LAYOUT_KEPT[x.view], `${x.view} is an exception, not a registry route`).toBeUndefined();
  }
});
