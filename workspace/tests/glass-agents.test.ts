import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { AgentSchema, DepartmentSchema } from '../src/shared/org';
import { MainSidebar } from '../src/renderer/shell/MainSidebar';
import { AgentViews } from '../src/renderer/space/AgentViews';
import { GlassAgent } from '../src/renderer/space/GlassAgent';
import { arm, buildTeams } from '../src/renderer/space/agent-map';
import { Orbit } from '../src/renderer/space/Orbit';
import type { BuildSession } from '../src/renderer/space/sessions';
import { AgentsBoard, type OkOrg } from '../src/renderer/space/tiles/AgentsBoard';

vi.mock('../src/renderer/api', () => ({ founderos: {}, isMac: true }));

const data: OkOrg = {
  ok: true, url: 'https://example.test', ms: 12, fetchedAt: '2026-12-01T04:18:00Z', activity: [], activityError: null,
  departments: [DepartmentSchema.parse({ id: 'edit', name: 'Editorial' })],
  agents: [
    AgentSchema.parse({ id: 'editor', name: 'Editor', status: 'running', departmentId: 'edit', tools: ['calendar', 'drive'] }),
    AgentSchema.parse({ id: 'proof', name: 'Proofreader', status: 'active', departmentId: 'edit' }),
    AgentSchema.parse({ id: 'conductor', name: 'Conductor', status: 'active' }),
  ],
};

function orbit(moving: boolean, open = false, stale = false) {
  const teams = buildTeams(data, stale);
  return renderToStaticMarkup(createElement(Orbit, {
    teams, moving, focus: open ? teams[0] : undefined, studio: false, live: [],
    onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  }));
}

test('the same conductor identifies the Agents tab and the hub that opens memory', () => {
  const sidebar = renderToStaticMarkup(createElement(MainSidebar, {
    config: null, nav: { tab: 'agents', layer: false }, onPress() {}, onSettings() {},
  }));
  expect(sidebar.split('data-tab="agents"')[1]?.split('</button>')[0]?.includes('data-glass-agent="conductor"')).toBe(true);
  expect(orbit(false).split('aria-label="Explore memory"')[1]?.includes('data-glass-agent="conductor"')).toBe(true);
});

test('agents have recognizable silhouettes that survive a roster reorder and a change of size', () => {
  const face = (id: string, size: number) => renderToStaticMarkup(createElement(GlassAgent, { id, size }))
    .match(/data-agent-shape="([^"]+)"/)?.[1];
  const ids = ['conductor', 'editor', 'proof', 'guide', 'scribe', 'librarian', 'operations', 'atlas'];
  const shapes = ids.map(id => face(id, 20));
  expect(shapes[0]).toBe('pebble');
  expect(new Set(shapes).size).toBeGreaterThanOrEqual(3);
  expect([...ids].reverse().map(id => face(id, 56)).reverse()).toEqual(shapes);
});

test('only reported work animates, pausing retains its status and stale readings clear it', () => {
  const faces = (html: string) => [...html.matchAll(/<svg [^>]*data-glass-agent="([^"]+)"[^>]*>/g)];
  const active = faces(orbit(true));
  expect(active.map(m => m[1]).sort()).toEqual(['conductor', 'editor']);
  expect(faces(orbit(true, true)).map(m => m[1]).sort()).toEqual(['conductor', 'editor', 'proof']);
  expect(active.filter(m => m[0].includes('data-moving')).map(m => m[1])).toEqual(['editor']);
  expect(faces(orbit(false)).filter(m => m[0].includes('data-running')).map(m => m[1])).toEqual(['editor']);
  expect(orbit(false).includes('data-moving')).toBe(false);
  expect(orbit(true, false, true).includes('data-running')).toBe(false);
});

test('the roster uses the same faces and never animates last-known work after a failed refresh', () => {
  const board = (stale: boolean) => renderToStaticMarkup(createElement(AgentsBoard, {
    active: true, feed: { data, loading: false, refresh() {}, error: stale ?
      { ok: false, url: data.url, message: 'offline', reason: 'unreachable', fetchedAt: data.fetchedAt } : null },
  }));
  expect([...board(false).matchAll(/data-glass-agent="([^"]+)"/g)].map(m => m[1]).sort()).toEqual(['conductor', 'editor', 'proof']);
  expect(board(false).match(/data-moving/g)).toHaveLength(1);
  expect(board(true).includes('data-running')).toBe(false);
});

test('the central conductor reports its own work independently of department workers', () => {
  const view = (status: string, active: boolean, stale = false) => {
    const agents = [{ ...data.agents[2]!, status }, data.agents[0]!];
    const html = renderToStaticMarkup(createElement(AgentViews, {
      active, sessions: [], onReveal() {}, feed: { data: { ...data, agents }, loading: false, refresh() {}, error: stale ?
        { ok: false, url: data.url, message: 'offline', reason: 'unreachable', fetchedAt: data.fetchedAt } : null },
    }));
    return html.match(/<svg data-glass-agent="conductor"[^>]*>/)?.[0];
  };
  expect(view('working', true)).toContain('data-moving');
  expect(view('running', false)).toContain('data-running');
  expect(view('running', false)).not.toContain('data-moving');
  expect(view('active', true)).not.toContain('data-running');
  expect(view('working', true, true)).not.toContain('data-running');
});

test('a path and its actual tool satellites belong to the same keyboard-accessible profile control', () => {
  for (const open of [false, true]) {
    const html = orbit(false, open);
    const controls = html.split('data-map-agent=').slice(1);
    expect(controls[0]?.includes('data-agent-path="editor"')).toBe(true);
    expect(controls[0]?.match(/data-agent-tool="[^"]+"/g)).toEqual(['data-agent-tool="calendar"', 'data-agent-tool="drive"']);
    expect(controls[1]?.includes('data-agent-tool')).toBe(false);
    expect(html.match(/role="button" [^>]*tabindex="0" [^>]*data-map-agent/g)).toHaveLength(2);
  }
});

test('the overview groups agents on paired guides and connects each tool once at its own branch', () => {
  const teams = buildTeams({ ...data, agents: [
    { ...data.agents[0]!, parentId: 'absent' },
    { ...data.agents[1]!, parentId: 'editor', tools: ['calendar', 'calendar', ' '] },
  ] });
  const render = (studio: boolean, open = false) => renderToStaticMarkup(createElement(Orbit, {
    teams, studio, focus: open ? teams[0] : undefined, live: [], moving: true,
    onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  }));
  const html = render(false);
  expect(html).not.toMatch(/data-orbit-network|data-network-link/);
  expect(html.match(/data-orbit-guide="\d+"/g)).toEqual(['data-orbit-guide="174"', 'data-orbit-guide="222"']);
  expect(html.match(/data-agent-tool="calendar"/g)).toHaveLength(2);
  expect(html.match(/data-agent-tool="drive"/g)).toHaveLength(1);
  expect(render(true)).not.toContain('data-orbit-guide');
  expect(render(false, true)).not.toContain('data-orbit-guide');
});

test.each([null, 'missing', 'unassigned'])('a missing department (%s) leaves the agent reachable under Unassigned', departmentId => {
  const teams = buildTeams({ ...data, agents: [{ ...data.agents[1]!, departmentId }] });
  const html = renderToStaticMarkup(createElement(Orbit, {
    teams, studio:false, live:[], moving:false, onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  }));
  expect(html).toMatch(/data-orbit-team="unassigned"[^]*?data-map-agent="proof"/);
});

test('only the Orbit overview offers Ask Conductor when a handler is available', () => {
  const teams = buildTeams(data);
  const props = { teams, studio: false, live: [], moving: false, onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {} };
  const render = (extra: Partial<Parameters<typeof Orbit>[0]>) =>
    renderToStaticMarkup(createElement(Orbit, { ...props, ...extra }));
  const onAsk = vi.fn();
  expect(render({ onAsk })).toMatch(/aria-label="Ask Conductor"[^]*?<circle [^>]*data-orbit-conductor/);
  expect(render({})).toContain('aria-label="Explore memory"');
  expect(render({ onAsk, studio: true })).toContain('aria-label="Explore memory"');
  expect(render({ onAsk, focus: teams[0] })).toContain('aria-label="All departments"');
});

test('neighboring branches share a joint at the inner guide and split into aligned tool forks at the outer one', () => {
  const branches = Array.from({ length: 6 }, (_, i) => arm(61, i, 6, false));
  expect(new Set(branches.map(({ head }) => JSON.stringify(head))).size).toBe(1);
  expect(new Set(branches.map(({ knee }) => JSON.stringify(knee))).size).toBe(2);
  expect(new Set(branches.map(({ tip }) => JSON.stringify(tip))).size).toBe(6);
  for (const open of [false, true]) {
    const { knee, path, tools } = arm(61, 1, 3, open, 24, 2);
    if (!open) expect(Math.hypot(knee.x - 540, knee.y - 320)).toBeCloseTo(174);
    expect(tools).toHaveLength(2);
    for (const tool of tools) {
      expect(tool.path?.startsWith('M' + path.split(' ').slice(-2).join(' '))).toBe(true);
      expect(tool.path?.endsWith(tool.point.x.toFixed(1) + ' ' + tool.point.y.toFixed(1))).toBe(true);
    }
  }
});

test('large departments keep a readable set of labels and offer every page of the team', () => {
  const teams = buildTeams({ ...data, agents: Array.from({ length: 23 }, (_, i) =>
    ({ ...data.agents[0]!, id: String(i), name: 'Long role ' + i })) });
  const html = renderToStaticMarkup(createElement(Orbit, {
    teams, moving: false, focus: teams[0], studio: false, live: [],
    onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  }));
  expect(html.match(/data-branch-name=/g)).toHaveLength(9);
  expect(html.includes('aria-label="Next agents')).toBe(true);
  expect(html.includes('aria-label="Previous agents')).toBe(true);
  expect(html.includes('1 of 3')).toBe(true);
  expect(html.includes('23 agents')).toBe(true);
  const overview = renderToStaticMarkup(createElement(Orbit, {
    teams, moving: false, studio: false, live: [], onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  }));
  expect(overview.match(/data-map-agent=/g)).toHaveLength(23);
  expect(overview.match(/data-glass-agent=/g)).toHaveLength(2);
  expect(overview).toContain('23 agents');
});

test.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12])('four projects connect through the gaps between %i department sectors', count => {
  const teams = buildTeams({ ...data, departments: Array.from({ length: count }, (_, i) =>
    DepartmentSchema.parse({ id: String(i), name: 'Department ' + i })), agents: [] });
  const live = ['A', 'B', 'C', 'D'].map<BuildSession>(project => ({
    paneId: project, project, agent: 'codex', title: 'Review', state: 'working', workspace: project,
    workspaceId: project, preset: 'codex', cwd: 'repo',
  }));
  const html = renderToStaticMarkup(createElement(Orbit, {
    teams, moving: false, studio: false, live, onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  }));
  const cards = [...html.matchAll(/data-live-project="[^"]+"[^]*?transform="translate\(([-\d.]+) ([\d.]+)\)"/g)];
  const labels = [...html.matchAll(/data-orbit-team="[^"]+"[^]*?transform="translate\(([\d.]+) ([\d.]+)\)" text-anchor="(start|end)"/g)];
  const routes = [...html.matchAll(/data-project-route="working" d="M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)C([^"]+)"/g)];
  const [, left, width] = html.match(/viewBox="(-?\d+) 0 (\d+) 640"/)!;
  expect(cards).toHaveLength(4);
  expect(labels).toHaveLength(count);
  expect(routes).toHaveLength(4);
  expect(html).not.toContain('data-project-flow');
  routes.forEach(([, x, y, dx, dy, curve], i) => {
    expect(Math.hypot(Number(x) - 540, Number(y) - 320)).toBeCloseTo(48, 0);
    expect(Math.hypot(Number(dx) - 540, Number(dy) - 320)).toBeGreaterThan(270);
    const direction = Math.atan2(Number(dy) - 320, Number(dx) - 540) * 180 / Math.PI;
    for (const team of teams) {
      const distance = Math.abs((direction - team.angle + 540) % 360 - 180);
      expect(distance).toBeGreaterThan(Math.min(26, 157 / count) + 1);
    }
    const cx = Number(cards[i]![1]), cy = Number(cards[i]![2]);
    expect(curve!.split(' ').slice(-2).map(Number)).toEqual([cx + (cx < 540 ? 114 : -114), cy]);
    expect(cx - 114).toBeGreaterThan(Number(left));
    expect(cx + 114).toBeLessThan(Number(left) + Number(width));
    expect(cy).toBeGreaterThan(54);
    expect(cy).toBeLessThan(606);
    for (const [, lx, ly, anchor] of labels) {
      const labelCenter = Number(lx) + (anchor === 'start' ? 103 : -103);
      if (Math.abs(labelCenter - cx) < 217) {
        // Include the status line above the card and the label's full click target.
        expect(Math.abs(Number(ly) - (cy - 8))).toBeGreaterThan(77);
      }
    }
  });
});
