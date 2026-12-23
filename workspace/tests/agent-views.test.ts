import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { AgentSchema, DepartmentSchema } from '../src/shared/org';
import { AgentsBoard, type OrgFeed } from '../src/renderer/space/tiles/AgentsBoard';
import { AgentViews } from '../src/renderer/space/AgentViews';
import { arm, buildTeams, orbitPoint, graphLayout } from '../src/renderer/space/agent-map';
import type { BuildSession } from '../src/renderer/space/sessions';
import { MemoryGraph } from '../src/renderer/space/MemoryGraph';
import { Orbit } from '../src/renderer/space/Orbit';

vi.mock('../src/renderer/api', () => ({ founderos: {} }));

const data: NonNullable<OrgFeed['data']> = {
  ok: true, url: 'https://test.test', ms: 4, fetchedAt: new Date().toISOString(), activityError: null,
  departments: ['Sales', 'Marketing'].map(name => DepartmentSchema.parse({ id: name, name })),
  agents: [
    AgentSchema.parse({ id: 'desk', name: 'Sales desk', status: 'active', departmentId: 'Sales', tools: ['calendar'] }),
    AgentSchema.parse({ id: 'writer', name: 'Newsletter', status: 'planned', departmentId: 'Marketing' }),
    AgentSchema.parse({ id: 'conductor', name: 'Conductor', status: 'active' }),
  ],
  activity: [{ agentId: 'desk', at: '2026-12-10T08:00:00Z', summary: 'Called back', kind: 'run', ok: true }],
};
const feed: OrgFeed = { data, loading: false, error: null, refresh() {} };
const work: BuildSession = { paneId: 'local', project: 'Shop', agent: 'codex', title: 'Checkout', state: 'working',
  workspace: 'Basket', workspaceId: 'basket', preset: 'codex', cwd: 'repo' };

test('the open department shows its full name behind the paths and clears it on return', () => {
  const teams = buildTeams(data);
  const props = { teams, moving: false, studio: false, live: [], onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {} };
  teams[1]!.name = 'Marketing and Partnerships';
  for (const focus of teams) {
    const html = renderToStaticMarkup(createElement(Orbit, { ...props, focus }));
    const label = html.match(/<text [^>]*data-department-backdrop[^>]*>[^<]+<\/text>/g);
    expect(label).toHaveLength(1);
    expect(label![0]).toContain('>' + focus.name + '</text>');
    expect(label![0]).toContain('aria-hidden="true"');
    expect(label![0]).toContain('pointer-events="none"');
    expect(html.indexOf(label![0]!)).toBeLessThan(html.indexOf('data-agent-path='));
  }
  for (const studio of [false, true])
    expect(renderToStaticMarkup(createElement(Orbit, { ...props, studio }))).not.toContain('data-department-backdrop');
});

test('expanded board columns carry the matching department name behind their cards', () => {
  const html = renderToStaticMarkup(createElement(AgentsBoard, { feed, active: true }));
  for (const { id, name } of data.departments) {
    const column = html.split('data-pillar="' + id + '"')[1]!.split('</section>')[0]!;
    expect(column.split('data-agent-card=')[0]).toMatch(new RegExp('data-department-backdrop[^>]*>' + name + '</text>'));
  }
});

test('the default view is a single orbit with one clickable department per team and one path per role', () => {
  const html = renderToStaticMarkup(createElement(AgentViews, { feed, active: true, sessions: [work], onReveal() {} }));
  expect(html).toContain('data-orbit=');
  expect(html.match(/data-orbit-team=/g)).toHaveLength(2);
  expect(html.match(/data-agent-path=/g)).toHaveLength(2);
  expect(html).toContain('Shop');
  expect(html).toContain('Checkout');
  for (const view of ['orbit', 'memory', 'studio', 'board', 'relay']) expect(html).toContain('data-agent-view="' + view + '"');
  expect(html).not.toMatch(/Timeline|Demo activity|data-agent-view="branches"/);
});

test('departments stay muted while workspaces can be identified by blue, violet and rose', () => {
  const names = Array.from({ length: 10 }, (_, i) => 'Group ' + i);
  const graph = graphLayout(names.map(name => ({
    name, total: 1, nodes: [{ id: name, title: name, folder: 'Notes' }], edges: [],
  })));
  const teams = buildTeams({ ...data, departments: names.map(name => DepartmentSchema.parse({ id: name, name })), agents: [] });
  const colors = graph.nodes.map(n => n.color);
  expect(new Set(colors).size).toBe(names.length);
  expect(new Set(teams.map(t=>t.color)).size).toBe(names.length);
  colors.forEach(color => {
    const channels = color.slice(1).match(/../g)!.map(c => parseInt(c, 16));
    expect(Math.max(...channels) - Math.min(...channels)).toBeLessThanOrEqual(64);

  });
});

test('the map identifies agents by face and only traces active work', () => {
  const teams = buildTeams({ ...data, agents: [{ ...data.agents[0]!, status: 'running' }, data.agents[1]!] });
  for (const studio of [false, true]) {
    const props = { teams, studio, live: [], onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {} };
    const html = renderToStaticMarkup(createElement(Orbit, { ...props, moving: false }));
    expect(html).toContain('data-glass-agent="desk"');
    expect(html).toContain('data-glass-agent="writer"');
    expect(html).toContain('1 working');
    expect(html).not.toMatch(/stroke-dasharray|orbit-flow/);
    const moving = renderToStaticMarkup(createElement(Orbit, { ...props, moving: true }));
    expect(moving.match(/orbit-flow/g) ?? []).toHaveLength(1);
  }
});

test('an active branch stays blue when paused and goes quiet with a stale roster', () => {
  const agents = [data.agents[0]!, { ...data.agents[0]!, id: 'runner', name: 'Second', status: 'running' }];
  const render = (stale: boolean) => renderToStaticMarkup(createElement(Orbit, {
    teams: buildTeams({ ...data, agents }, stale), moving: false, studio: false, live: [],
    onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {},
  }));
  const paused = render(false);
  expect(paused).toMatch(/data-agent-path="runner"[^>]*stroke="var\(--dashboard-blue\)"/);
  expect(paused).not.toMatch(/data-agent-path="desk"[^>]*stroke="var\(--dashboard-blue\)"|orbit-flow/);
  expect(render(true)).not.toMatch(/--dashboard-blue|orbit-flow|1 working/);
});

test('department links name the neighbors and wrap around without leaving the map', () => {
  const teams = buildTeams({ ...data, departments: [...data.departments, DepartmentSchema.parse({ id: 'ops', name: 'Operations' })] });
  const map = (focus?: typeof teams[number]) => renderToStaticMarkup(createElement(Orbit, {
    teams, focus, studio: false, moving: false, live: [], onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {},
  }));
  expect(map()).not.toContain('Next department');
  expect(map(teams[0])).toContain('aria-label="Previous department · Operations"');
  expect(map(teams[0])).toContain('aria-label="Next department · Marketing"');
  expect(map(teams[2])).toContain('aria-label="Next department · Sales"');
  expect(map(teams[0])).toContain('aria-label="All departments"');
  teams[2]!.name = 'W'.repeat(48);
  expect(map(teams[0])).toMatch(/<text [^>]*font-family="var\(--font-code\)"[^>]*>W{17}…<\/text>/);
  expect(map(teams[0])).toContain('>Sales · 1 agent</text>');
});

test('agent selection uses a visible edge for pointer and keyboard input without a hover glow', () => {
  const css = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  expect(css).not.toMatch(/\.orbit-hit:hover[^{]*\{[^}]*drop-shadow/);
  for (const state of [':hover', ':focus-visible', '[aria-pressed="true"]'])
    expect(css).toContain('.orbit-hit' + state + ' .orbit-face');
});

test('a system preference for reduced motion disables flow, including before the map mounts', () => {
  const css = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.orbit-flow\s*\{[^}]*animation: none/);
});

test('an offline roster still shows available work and lets the operator choose Memory', () => {
  const offline = { ...feed, data: null, error: { ok: false as const, reason: 'unreachable' as const,
    url: 'https://test.test', message: 'offline', fetchedAt: new Date().toISOString() } };
  const html = renderToStaticMarkup(createElement(AgentViews, { feed: offline, active: true, sessions: [work], onReveal() {} }));
  expect(html).toContain('data-agent-view="memory"');
  expect(html).toContain('Checkout');
  expect(html).toContain('offline');
});

test('Orbit shows the actual project task even when the session title starts with an attention request', () => {
  const current = { ...work, title: '[ ! ] Action Required | Check the UI' };
  const html = renderToStaticMarkup(createElement(AgentViews, { feed, active: true, sessions: [current], onReveal() {} }));
  expect(html).toContain('>Check the UI<');
  expect(html).toContain('>Action required</text>');
  expect(html).toContain(current.title);
});

test('maps show partial coverage alongside the projects that are still live', () => {
  const html = renderToStaticMarkup(createElement(AgentViews, { feed, active: true, sessions: [work],
    warning: 'Mac mini offline', onReveal() {} }));
  expect(html).toContain('Mac mini offline');
  expect(html).toContain('data-live-project="Shop"');
});

test('Studio leaves room for the lower department and all three working projects', () => {
  for (const count of [4, 6, 8]) {
    const base = buildTeams(data)[0]!;
    const teams = Array.from({ length: count }, (_, n) => ({ ...base, angle: 360 * n / count, id: String(n) }));
    const live = ['One', 'Two', 'Three'].map(project => ({ ...work, project, paneId: project }));
    const html = renderToStaticMarkup(createElement(Orbit, { teams, studio: true, moving: true, live,
      onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {} }));
    const lower = 320 + Math.max(...teams.map(t => Math.sin(t.angle * Math.PI / 180))) * 217 + 116;
    const height = Number(html.match(/viewBox="0 0 1080 (\d+)"/)?.[1]);
    const rows = [...html.matchAll(/data-live-project="[^"]+"[^]*?transform="translate\([\d.]+ ([\d.]+)\)"/g)];
    expect(rows).toHaveLength(3);
    for (const [, y] of rows) {
      expect(Number(y) - 30).toBeGreaterThan(lower);
      expect(Number(y) + 34).toBeLessThan(height);
    }
  }
});

test('reported enabled and historical runs do not move agents or claim work in progress', () => {
  const teams = buildTeams(data);
  const sales = teams.find(t => t.name === 'Sales')!;
  expect(sales.agents[0]?.event?.summary).toBe('Called back');
  expect(sales.agents[0]?.running).toBe(false);
  expect(buildTeams({ ...data, agents: [{ ...data.agents[0]!, status: 'running' }] })
    .find(t => t.name === 'Sales')!.agents[0]?.running).toBe(true);
  expect(buildTeams({ ...data, agents: [{ ...data.agents[0]!, departmentId: 'gone' }] })
    .some(t => t.agents.some(a => a.id === 'desk'))).toBe(true);
});

test('an incoming result pulses once without being counted as ongoing work', () => {
  const at = '2026-12-15T00:34:00.000Z';
  const snapshot = { ...data, fetchedAt: '2026-12-15T00:34:10.000Z', activity: [{ ...data.activity![0]!, at }] };
  const teams = buildTeams(snapshot);
  expect(teams[0]!.agents[0]).toMatchObject({ running: false, recent: true });
  for (const studio of [false, true]) {
    const props = { teams, moving: true, studio, live: [], onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {} };
    const html = renderToStaticMarkup(createElement(Orbit, props));
    expect(html).toContain('data-agent-result="desk"');
    expect(html).not.toMatch(/orbit-busy|working/i);
    expect(renderToStaticMarkup(createElement(Orbit, { ...props, moving: false }))).not.toContain('data-agent-result');
  }
  for (const fetchedAt of ['2026-12-15T00:35:26Z', '2026-12-14T23:59:01Z', 'invalid']) {
    expect(buildTeams({ ...snapshot, fetchedAt })[0]!.agents[0]?.recent).toBe(false);
  }
});

test('a stale roster leaves unrelated live projects in motion and clears its own signals', () => {
  const stale = { ...feed, data: { ...data, agents: [{ ...data.agents[0]!, status: 'running' }] },
    error: { ok: false as const, reason: 'unreachable' as const, url: data.url, message: 'offline', fetchedAt: data.fetchedAt } };
  const html = renderToStaticMarkup(createElement(AgentViews, { feed: stale, active: true, sessions: [work], onReveal() {} }));
  expect(html).toContain('data-project-flow');
  expect(html).not.toMatch(/1 working|data-agent-result/i);
});

test('labels at the top and bottom stay inside the orbit when a fourth department is added', () => {
  const base = buildTeams(data)[0]!;
  const teams = Array.from({ length: 4 }, (_, n) => ({ ...base, angle: 90 * n, id: String(n) }));
  const html = renderToStaticMarkup(createElement(Orbit, { teams, studio: false, moving: true, live: [],
    onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {} }));
  const positions = [...html.matchAll(/data-orbit-team="[^"]+"[^]*?transform="translate\([\d.]+ ([\d.]+)\)"/g)];
  expect(positions).toHaveLength(4);
  for (const [, y] of positions) expect(Number(y) >= 28 && Number(y) <= 605).toBe(true);
});

test('the core rim stays centered and current sessions are visible as projects on the map', () => {
  const props = { teams: buildTeams(data), moving: true, live: [work], onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {} };
  for (const studio of [false, true]) {
    const html = renderToStaticMarkup(createElement(Orbit, { ...props, studio }));
    expect(html).toContain('data-core-rim="" transform="translate(-540 -320)"');
    expect(html).toContain('data-live-project="Shop"');
    expect(html).toContain('Checkout');
    expect(html).toContain('>Codex working</text>');
    expect(html).toContain('data-project-flow');
    const paused = renderToStaticMarkup(createElement(Orbit, { ...props, studio, moving: false }));
    expect(paused).not.toContain('data-project-flow');
  }
});

test('paths reach into the outer bands, then open into matching curves without reversing the wheel', () => {
  const center = orbitPoint(0, 0);
  for (const n of [1, 3, 5, 7, 10]) {
    for (let i = 0; i < n; i++) {
      const closed = arm(60, i, n, false);
      const open = arm(60, i, n, true);
      expect(Math.hypot(closed.tip.x - center.x, closed.tip.y - center.y)).toBeGreaterThan(215);
      expect(closed.path.replace(/[-\d., ]/g, '')).toBe(open.path.replace(/[-\d., ]/g, ''));
      expect(open.tip.y).toBeLessThan(open.head.y);
      expect(open.path).not.toMatch(/NaN|Infinity/);
      expect(open.tip.x).toBeGreaterThanOrEqual(75);
      expect(open.tip.x).toBeLessThanOrEqual(1005);
    }
  }
});

test('one deterministic knowledge graph retains the provided links and omits missing endpoints', () => {
  const nodes = ['a','b','c'].map(id => ({ id, title: 'Topic ' + id, folder: 'Sales' }));
  const source = [{ name: 'Sales', total: 4, nodes, edges: [{ source: 'b', target: 'c' }, { source: 'a', target: 'x' }] }];
  const layout = graphLayout(source);
  expect(layout).toEqual(graphLayout(source));
  expect(layout.nodes.map(n => n.id).sort()).toEqual(['a', 'b', 'c']);
  expect(layout.edges).toHaveLength(1);
  expect(layout.edges[0]?.source.id).toBe('b');
  expect(layout.edges[0]?.target.id).toBe('c');
  expect(layout.nodes.every(p => p.x > 12 && p.x < 1068 && p.y > 12 && p.y < 628)).toBe(true);
  expect(graphLayout([]).nodes).toEqual([]);
  const html = renderToStaticMarkup(createElement(MemoryGraph, { workspaces: source }));
  expect(html.match(/data-memory-node=/g)).toHaveLength(3);
  expect(html).toContain('Topic a');
  expect(html).not.toContain('data-orbit-team');
});

test('smaller workspaces spread across the graph without clustering along the outer edges', () => {
  const groups = [100,20,17,7,6].map((total, i) => {
    const nodes = Array.from({ length: total }, (_, j) => ({ id: i + '-' + j, title: 'Work item ' + j, folder: 'Records' }));
    return { name: 'Team ' + i, total, nodes, edges: nodes.slice(1).map(n => ({ source: nodes[0]!.id, target: n.id })) };
  });
  const { nodes } = graphLayout(groups);
  expect(nodes).toHaveLength(150);
  for (const w of groups) {
    const group = nodes.filter(n => n.workspace === w.name);
    for (const k of ['x', 'y'] as const) {
      const a = group.map(n => n[k]);
      expect(Math.max(...a) - Math.min(...a)).toBeGreaterThan(65);
      expect(a.filter(p => p < 49 || p > (k === 'x' ? 1030 : 589)).length).toBeLessThan(3);
    }
  }
});

test('Orbit and Studio use the FounderOS hub, identify each agent and keep working indicators when motion is paused', () => {
  const teams = buildTeams({ ...data, agents: [{ ...data.agents[0]!, status: 'running' }, data.agents[1]!] });
  for (const studio of [false, true]) {
    const html = renderToStaticMarkup(createElement(Orbit, {
      teams, studio, moving: false, live: [], onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {},
    }));
    expect(html).toContain('data-glass-agent="conductor"');
    expect(html.match(/data-map-agent=/g)).toHaveLength(2);
    expect(html).toContain('Sales desk · Running');
    expect(html).toContain('Newsletter · Planned');
    expect(html).not.toMatch(/orbit-flow|orbit-busy|orbit-glaze/);
  }
});

test('a blocked session is reachable on the map with no green or moving project route', () => {
  const waiting = { ...work, title: '[ ! ] Action Required | Check the UI' };
  const map = (sessions: BuildSession[]) => renderToStaticMarkup(createElement(AgentViews, { feed, active: true, sessions, onReveal() {} }));
  const blocked = map([waiting]);
  expect(blocked).toContain('>Action required</text>');
  expect(blocked).toContain('data-project-route="waiting"');
  expect(blocked).toContain('data-tone="warn"');
  expect(blocked).not.toMatch(/data-project-flow|data-tone="ok"| working/i);
  const mixed = map([work, { ...waiting, paneId: 'blocked' }]);
  expect(mixed).toContain('>Action required</text>');
  expect(mixed).toContain('data-tone="ok"');
  expect(mixed).not.toMatch(/2 working/i);
  expect(map([{ ...waiting, state: 'ended' }])).not.toContain('data-live-project');
  expect(map([work])).toMatch(/<g [^>]*stroke="var\(--dashboard-blue\)"[^>]*pointer-events="none"[^>]*>[^]*?data-project-route="working"[^]*?data-project-flow/);
});

test('the open branch fits long unbroken tasks and tool names between adjacent labels', () => {
  const focus = buildTeams(data)[0]!;
  focus.agents = Array.from({length: 9}, (_, i) => ({
    ...focus.agents[0]!, id: String(i), name: 'W'.repeat(48), event: undefined, role: 'W'.repeat(60), tools: ['M'.repeat(43)],
  }));
  const html = renderToStaticMarkup(createElement(Orbit, {
    teams: [focus], focus, moving: true, studio: false, live: [], onFocus() {}, onReveal() {}, onAgent() {}, onMemory() {},
  }));
  expect(html).not.toMatch(/<t(?:ext|span) [^>]*>W{14}/);
  expect(html.match(/<text [^>]*font-family="var\(--font-code\)"[^>]*>M{10}…<\/text>/g)).toHaveLength(9);
  expect(html).toMatch(/aria-hidden="true"[^>]*>[^<]*<g [^>]*data-orbit-team/);
});

test.each([false, true])('project activity keeps the hub and chat connector aligned, Studio %s', studio => {
  const teams = buildTeams({ ...data, departments: Array.from({ length: 9 }, (_, i) =>
    DepartmentSchema.parse({ id: String(i), name: 'Team ' + i })), agents: [] });
  const box = (live: BuildSession[]) => renderToStaticMarkup(createElement(Orbit, {
    teams, studio, moving: true, live, onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  })).match(/viewBox="([^"]+)"/)?.[1];
  expect(box([])).toBe(box([work]));
});

test('small memory maps fit the view and show all five topic names', () => {
  const nodes = ['Release brief', 'Prototype', 'Review', 'Test notes', 'Launch'].map((title, n) =>
    ({ title, id: String(n), folder: 'Development' }));
  const workspaces = [{ name: 'Test project', total: 5, nodes, edges: nodes.slice(1).map(n => ({ source: '0', target: n.id })) }];
  const graph = graphLayout(workspaces);
  const xs = graph.nodes.map(n => n.x);
  expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(520);
  const html = renderToStaticMarkup(createElement(MemoryGraph, { workspaces }));
  for (const n of nodes) expect(html).toContain('data-memory-label="' + n.id + '"');
});

test('Memory keeps its geometry when the backend returns the same topics in a different order', () => {
  const nodes = Array.from({length: 25}, (_,i) => ({id: String(i), title: 'Note ' + i, folder: 'Studio'}));
  const group = {name: 'Studio', total: 25, nodes, edges: nodes.slice(1).map(n => ({source: '0', target: n.id}))};
  const coords = (w: typeof group) => Object.fromEntries(graphLayout([w]).nodes.map(n=>[n.id,[n.x,n.y]]));
  expect(coords(group)).toEqual(coords({...group, nodes: nodes.slice().reverse(), edges: group.edges.slice().reverse()}));
});

test('dense Memory maps keep every real edge for inspection with fewer tracks and fixed, non-overlapping labels', () => {
  const nodes = Array.from({ length: 110 }, (_, i) => ({ id: String(i), title: 'Topic ' + i + ' '.repeat(2) + 'W'.repeat(24), folder: 'Work' }));
  const workspaces = [{ name: 'Desk', total: 115, nodes, edges: nodes.flatMap((n,i) =>
    nodes.slice(i+1,i+16).map(m => ({ source: n.id, target: m.id }))) }];
  const graph = graphLayout(workspaces);
  expect(graph.edges).toHaveLength(workspaces[0]!.edges.length);
  expect(graph.overview.length).toBeLessThanOrEqual(2 * graph.nodes.length);
  expect(graph.overview.every(e => graph.edges.includes(e))).toBe(true);
  expect(graph.labels.length).toBeGreaterThan(5);
  for (const label of graph.labels) {
    expect(label.x - label.width / 2).toBeGreaterThanOrEqual(0);
    expect(label.x + label.width / 2).toBeLessThanOrEqual(1080);
    expect(label.y).toBeGreaterThan(10);
    expect(label.y).toBeLessThan(630);
    expect(graph.labels.some(other => label !== other &&
      Math.abs(label.x - other.x) < (label.width + other.width)/2 && Math.abs(label.y - other.y) < 21)).toBe(false);
    expect(graph.nodes.some(n => Math.abs(n.x - label.x) < label.width/2 + 6 && Math.abs(n.y - label.y) < 16)).toBe(false);
  }
  const html = renderToStaticMarkup(createElement(MemoryGraph, { workspaces }));
  expect(html).toContain('aria-label="Workspaces"');
  expect(html).not.toContain('Optimal Engine');
  expect(html).toContain('data-memory-inspector');
  expect(html).toContain('110 of 115');
});

test('Memory names each workspace on the graph and fills the view with the chosen group in its original color', () => {
  const groups = [100,20,17,7,6].map((total,i) => {
    const nodes = Array.from({ length: total }, (_, j) => ({ id: i+'-'+j, title: 'Work item ' + j, folder: 'Records' }));
    return { name: 'Team ' + i, total, nodes, edges: nodes.slice(1).map(n => ({ source: nodes[0]!.id, target: n.id })) };
  });
  const graph = graphLayout(groups);
  const html = renderToStaticMarkup(createElement(MemoryGraph, { workspaces: groups }));
  expect(html.match(/data-memory-workspace=/g)).toHaveLength(5);
  for (const w of groups) {
    const selected = graphLayout(groups, w.name);
    expect(selected.nodes.length).toBe(w.total);
    expect(selected.nodes[0]?.color).toBe(graph.nodes.find(n => n.workspace === w.name)?.color);
    const xs = selected.nodes.map(n => n.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(500);
  }
});

test('local Memory follows both directions by depth and never adds links between unrelated topics', () => {
  const nodes = ['a','b','c','d','e','unlinked'].map(id => ({ id, title: 'Topic ' + id, folder: 'Launch' }));
  const edges = ['ab','cb','bd','de','ec'].map(pair => ({source: pair[0]!, target: pair[1]!}));
  const data = [{name: 'Work', total: 6, nodes, edges}];
  const local = graphLayout(data, '', 'b', 1);
  expect(local.nodes.map(n => n.id).sort()).toEqual(['a','b','c','d']);
  expect(local.nodes.find(n => n.id === 'b')).toMatchObject({ x: 540, y: 320, inbound: 2 });
  expect(local.edges.map(e => e.source.id + e.target.id).sort()).toEqual(['ab','bd','cb']);
  const deeper = graphLayout(data, '', 'b', 2);
  expect(deeper.nodes.map(n => n.id).sort()).toEqual(['a','b','c','d','e']);
  expect(deeper.edges).toHaveLength(5);
  expect(graphLayout(data, '', 'unlinked', 1).nodes).toHaveLength(1);
  expect(graphLayout(data, '', 'missing', 1).nodes).toHaveLength(6);
  expect(data[0]!.nodes).toHaveLength(6);
});

test('Memory offers graph navigation and reveals extra names with room to zoom', () => {
  const nodes = Array.from({length: 80}, (_,i) => ({ id: String(i), title: 'Note ' + i, folder: 'Studio' }));
  const workspaces = [{ name: 'Studio', total: 80, nodes, edges: nodes.slice(1).map(n => ({source: '0',target:n.id})) }];
  const graph = graphLayout(workspaces);
  expect(graph.detailLabels.length).toBeGreaterThan(graph.labels.length);
  const html = renderToStaticMarkup(createElement(MemoryGraph,{workspaces}));
  for (const label of ['Zoom in','Zoom out','Fit graph']) expect(html).toContain('aria-label="' + label + '"');
  expect(html).toContain('data-space-ui');
});

test('changing local graph depth keeps discovered topics stationary, including a dense hub', () => {
  const nodes = Array.from({length:100}, (_,i) => ({ id: String(i), title: 'Note ' + i, folder: 'Team' }));
  const edges = nodes.slice(1,99).map(n => ({source:n.id, target:'0'}));
  edges.push({source:'99',target:'1'});
  const data = [{ name: 'Hub', total: 100, nodes, edges }];
  const first = graphLayout(data, '', '0', 1);
  const second = graphLayout(data, '', '0', 2);
  for (const n of first.nodes) {
    expect(second.nodes.find(m=>m.id===n.id)).toMatchObject({x:n.x,y:n.y});
  }
  expect(second.nodes).toHaveLength(100);
  for (const [i,n] of second.nodes.entries()) {
    expect(second.nodes.slice(i+1).some(m=>Math.hypot(m.x-n.x,m.y-n.y)<17)).toBe(false);
  }
});

test('Memory avoids repeating identical abbreviations while keeping separate topics available', () => {
  const nodes = ['Same title', 'Same title', 'Long repeated label for this topic A', 'Long repeated label for this topic B']
    .map((title,i) => ({id:String(i),title,folder:'Ops'}));
  const graph = graphLayout([{name:'Ops',total:4,nodes,edges:[]}]);
  expect(graph.nodes).toHaveLength(4);
  expect(new Set(graph.labels.map(n => n.text)).size).toBe(graph.labels.length);
});
