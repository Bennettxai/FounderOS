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
  expect(shapes[0]).toBe('drop');
  expect(new Set(shapes).size).toBeGreaterThanOrEqual(3);
  expect([...ids].reverse().map(id => face(id, 56)).reverse()).toEqual(shapes);
});

test('only reported work animates, pausing retains its status and stale readings clear it', () => {
  const faces = (html: string) => [...html.matchAll(/<svg [^>]*data-glass-agent="([^"]+)"[^>]*>/g)];
  const active = faces(orbit(true));
  expect(active.map(m => m[1]).sort()).toEqual(['conductor', 'editor', 'proof']);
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

test('only the Orbit overview draws a quiet web behind the existing avatars from actual roster links', () => {
  const teams = buildTeams({ ...data, agents: [
    { ...data.agents[0]!, parentId: 'absent' },
    { ...data.agents[1]!, parentId: 'editor', tools: ['calendar', 'calendar', ' '] },
  ] });
  const render = (studio: boolean, open = false) => renderToStaticMarkup(createElement(Orbit, {
    teams, studio, focus: open ? teams[0] : undefined, live: [], moving: true,
    onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  }));
  const html = render(false);
  const web = html.match(/<g data-orbit-network[^]*?<\/g>/)?.[0];
  expect(web).toBeDefined();
  expect(web).toContain('pointer-events="none"');
  expect(web).not.toMatch(/<text|data-glass-agent|role="button"/);
  expect(web?.match(/data-network-node="tool"/g)).toHaveLength(2);
  expect(web?.match(/data-network-link="uses"/g)).toHaveLength(3);
  expect(web?.match(/data-network-link="reports"/g)).toHaveLength(1);
  expect(web?.match(/data-network-link="member"/g)).toHaveLength(2);
  expect(html.indexOf('data-orbit-network')).toBeLessThan(html.indexOf('data-glass-agent'));
  expect(html.match(/data-glass-agent=/g)).toHaveLength(3);
  expect(render(true).includes('data-orbit-network')).toBe(false);
  expect(render(false, true).includes('data-orbit-network')).toBe(false);
});

test.each([null, 'missing', 'unassigned'])('a missing department (%s) cannot create a membership link', departmentId => {
  const teams = buildTeams({ ...data, agents: [{ ...data.agents[1]!, departmentId }] });
  const html = renderToStaticMarkup(createElement(Orbit, {
    teams, studio:false, live:[], moving:false, onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  }));
  expect(html.includes('data-orbit-network')).toBe(false);
  expect(html.includes('data-map-agent="proof"')).toBe(true);
});

test('the center only participates when the roster supplies Conductor and the relevant links', () => {
  const teams = buildTeams({ ...data, agents: [{ ...data.agents[1]!, parentId: 'conductor' }] });
  const render = (present: boolean) => renderToStaticMarkup(createElement(Orbit, {
    teams, studio:false, live:[], moving:false, onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
    conductor: present ? {...data.agents[2]!, tools:['calendar']} : undefined,
  }));
  expect(render(false)).not.toMatch(/data-network-link="(uses|reports)"/);
  const html=render(true);
  expect(html.match(/data-network-link="reports"/g)).toHaveLength(1);
  expect(html.match(/data-network-link="uses"/g)).toHaveLength(1);
  expect(html.match(/data-glass-agent="conductor"/g)).toHaveLength(1);
});

test('overview agents and tool paths leave the central network visible', () => {
  for (let i=0; i<9; i++) {
    const {head,knee,tip}=arm(0,i,9,false);
    const radius=(p:typeof head)=>Math.hypot(p.x-540,p.y-320);
    expect(radius(head)).toBeGreaterThan(154);
    expect(radius(knee)).toBeGreaterThan(radius(head));
    expect(radius(tip)).toBeGreaterThan(radius(knee));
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
});

test('live projects stay clear of the outer labels on an eight-department map', () => {
  const teams = buildTeams({ ...data, departments: Array.from({ length: 8 }, (_, i) =>
    DepartmentSchema.parse({ id: String(i), name: 'Department ' + i })), agents: [] });
  const live = ['A', 'B', 'C', 'D'].map<BuildSession>(project => ({
    paneId: project, project, agent: 'codex', title: 'Review', state: 'working', workspace: project,
    workspaceId: project, preset: 'codex', cwd: 'repo',
  }));
  const html = renderToStaticMarkup(createElement(Orbit, {
    teams, moving: false, studio: false, live, onFocus() {}, onAgent() {}, onMemory() {}, onReveal() {},
  }));
  const cards = [...html.matchAll(/data-live-project="[^"]+"[^]*?transform="translate\([\d.]+ ([\d.]+)\)"/g)];
  expect(cards).toHaveLength(4);
  for (const [, y] of cards) expect(Number(y) - 54).toBeGreaterThan(640);
});
