import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { AgentSchema, DepartmentSchema } from '../src/shared/org';
import { AgentsTab } from '../src/renderer/space/AgentsTab';
import { agentProjects, agentSources, isRunningSession } from '../src/renderer/space/agent-projects';
import type { BuildSession } from '../src/renderer/space/sessions';
import { AgentsBoard, type OrgFeed } from '../src/renderer/space/tiles/AgentsBoard';

vi.mock('../src/renderer/apps/guest-mark', () => ({ markSwap: vi.fn() }));

function session(paneId: string, state: string, extra: Partial<BuildSession> = {}): BuildSession {
  return { paneId, state, project: 'Studio', workspace: 'Checkout', workspaceId: 'dev', title: 'Fix checkout',
    preset: 'shell', cwd: 'repo', agent: 'codex', ...extra };
}

const feed: OrgFeed = {
  data: {
    ok: true, url: 'http://localhost:4100', fetchedAt: '2026-12-15T00:01:00Z', ms: 18,
    departments: [DepartmentSchema.parse({ id: 'sales', name: 'Sales' })],
    agents: [AgentSchema.parse({ id: 'lead', name: 'Lead pulse', status: 'active', departmentId: 'sales' })],
    activity: [{ agentId: 'lead', summary: 'Read new leads', kind: 'run', at: new Date().toISOString() }],
    activityError: null,
  },
  error: null, loading: false, refresh() {},
};

function render(sessions: BuildSession[], options: Partial<Parameters<typeof AgentsTab>[0]> = {}) {
  return renderToStaticMarkup(createElement(AgentsTab, {
    page: '/agents', onPage() {}, base: 'https://mini.test', reloadSeq: 0,
    feed, sessions, error: null, loading: false, onReveal() {}, onGraph() {}, ...options,
  }));
}

test('Agents starts on the live overview with Skills and Org Chart available without loading web pages', () => {
  const html = render([]);
  expect(html).toContain('data-agent-section="/agents" aria-pressed="true"');
  expect(html).toContain('data-agent-section="/skills" aria-pressed="false"');
  expect(html).toContain('data-agent-section="/org" aria-pressed="false"');
  expect(html).toContain('>Skills<');
  expect(html).toContain('>Org Chart<');
  expect(html).not.toContain('data-page-route=');
});

test.each(['/skills', '/org'] as const)('%s opens just the chosen live page inside Agents', page => {
  const html = render([session('task', 'working')], { page });
  expect(html).toContain(`data-agent-section="${page}" aria-pressed="true"`);
  expect([...html.matchAll(/data-page-route="([^"]+)"/g)].map(m => m[1])).toEqual([page]);
  expect(html).toContain('data-agents-graph');
  expect(html).not.toContain('data-agent-project=');
  expect(html).not.toContain('data-agent-card=');
});

test('the board describes roster membership as enabled, separate from running sessions', () => {
  const html = renderToStaticMarkup(createElement(AgentsBoard, { feed, active: true }));
  expect(html).toContain('1 agent · 1 enabled · 1 pillar');
  expect(html).toContain('Lead pulse · Enabled');
  expect(html).toContain('data-agent-card="lead"');
  expect(html).toContain('Read new leads');
});

test('groups active work by project, ranks idle last and never reorders the source list', () => {
  const rows = [
    session('quiet', 'idle', { project: 'Archive' }),
    session('open', 'live', { project: '', workspace: 'FounderOS', preset: 'codex' }),
    session('waiting', 'waiting'), session('rest', 'idle'),
    session('one', ' WORKING '), session('two', 'running', { workspace: 'Orders' }),
    session('start', 'starting', { project: 'Site' }),
  ];
  const { projects, running, idle } = agentProjects(rows);
  expect([running, idle]).toEqual([2, 2]);
  expect(projects.map(p => [p.name, p.running])).toEqual([['Studio', 2], ['Site', 0], ['FounderOS', 0], ['Archive', 0]]);
  expect(projects[0]?.sessions.map(s => s.state)).toEqual(['working', 'running', 'waiting', 'idle']);
  expect(rows[0]?.paneId).toBe('quiet');
  expect(rows[4]?.state).toBe(' WORKING ');
});

test('an offline source never suppresses current work or animates stale projects from that source', () => {
  const here = { sessions: [session('here', 'working')], error: null };
  const there = { sessions: [session('there', 'working')], error: null };
  const both = [...here.sessions, ...there.sessions];
  expect(agentSources(here, there)).toEqual({ sessions: both, error: null, warning: null });
  for (const [a, b] of [[here, there], [there, here]] as const) {
    const down = { ...b, error: 'offline' };
    const mixed = a === here ? agentSources(a, down) : agentSources(down, a);
    expect(mixed.sessions).toEqual(a.sessions);
    expect(mixed.error).toBeNull();
    expect(mixed.warning).toContain('offline');
  }
  const offline = { ...here, error: 'no connection' };
  expect(agentSources(offline, null)).toMatchObject(offline);
  expect(agentSources(offline, { ...there, error: 'offline' })).toMatchObject({ sessions: both, error: expect.any(String) });
});

test('only identified agents reporting work count, regardless of preset, title or roster activity', () => {
  const excluded = [
    ...[null, '', 'shell', 'unknown'].map(agent => session('shell', 'working', { agent, title: 'Codex' })),
    ...['exited', 'ended', 'disconnected', 'stopped'].map(state => session('gone', state)),
  ];
  expect(excluded.some(isRunningSession)).toBe(false);
  expect(agentProjects(excluded).projects).toEqual([]);
  for (const state of ['live', 'active', 'waiting', 'starting', 'idle', 'unknown']) {
    expect(isRunningSession(session('one', state))).toBe(false);
  }
  expect(isRunningSession(session('one', 'Running'))).toBe(true);
  const html = render(excluded);
  expect(html).toContain('data-running="0"');
  expect(html).toContain('No agent sessions');
  expect(html).toContain('data-org-state="ok"');
});

test('leads with project and workspace, offers keyboard buttons, hides idle rows and reuses the board', () => {
  const html = render([session('idle', 'idle'), session('task', 'working', { device: 'Mac mini' }), session('started', 'starting')]);
  expect(html).toContain('data-agent-project="Studio"');
  expect(html).toContain('data-running="1"');
  expect(html).toContain('data-idle="1"');
  expect(html).toContain('data-agent-idle');
  expect(html).not.toContain('data-agent-session="idle"');
  expect(html).toMatch(/<button [^>]*data-agent-session="task"/);
  expect(html).toContain('data-agent-state="starting"');
  expect(html).toContain('1 of 2 running');
  expect(html).toContain('Fix checkout');
  expect(html).toContain('Mac mini');
  expect(html).toContain('Checkout');
  expect(html).toContain('Show on canvas');
  expect(html.split('data-agents-graph')[1]?.split('</button>')[0]).toContain('Memory');
  expect(html).toContain('data-agent-card="lead"');
  expect(html).toContain('data-pillar="sales"');
});

test('idle sessions stay out of the way and an in-progress refresh keeps the last report visible', () => {
  const quiet = render([session('one', 'idle')]);
  expect(quiet).toContain('1 idle');
  expect(quiet).not.toContain('data-agent-project=');
  const pending = render(['a', 'b', 'c'].map(id => session(id, 'starting')), { loading: true });
  expect(pending).toContain('data-session-status="refreshing"');
  expect(pending).toContain('3 starting');
  expect(pending).toContain('data-running="0"');
});

test('project rows make the task readable while preserving a terminal attention request', () => {
  const title = '[ ! ] Action Required | Check checkout';
  const agent = session('task', 'working', { title });
  const html = render([agent]);
  expect(html).toContain('>Check checkout<');
  expect(html).toContain('>Action required<');
  expect(html).toContain(title);
  expect(render([session('other', 'working', { title: 'Update | Test' })])).toContain('>Update | Test<');
  expect(agent.title).toBe(title);
});

test('the work strip fits up to four simultaneous projects without showing half a card', () => {
  const html = render(['1','2','3','4'].map(project => session(project, 'working', { project })));
  expect(html).toContain('data-project-count="4"');
});

test('loading, failed and stale reads are distinct from an empty successful read', () => {
  const loading = render([], { loading: true });
  expect(loading).toContain('data-session-status="loading"');
  expect(loading).not.toContain('No agent sessions');
  const failed = render([], { error: 'Host offline' });
  expect(failed).toContain('data-session-status="error"');
  expect(failed).toContain('Host offline');
  expect(failed).not.toContain('data-running=');
  const stale = render([session('task', 'working')], { error: 'No connection' });
  expect(stale).toContain('data-session-status="stale"');
  expect(stale).toContain('Last reported');
  expect(stale).not.toContain('data-running="1"');
  expect(stale).not.toContain('text-g-ok');
  expect(stale).toMatch(/aria-label="Show on canvas [^"]*Last reported working"/);
  expect(stale).toContain('data-agent-session="task"');
  expect(stale).toContain('data-org-state="ok"');
});

test('an alternate view replaces only the board and keeps the project summary', () => {
  const html = render([session('open', 'live')], { children: createElement('div', null, 'Orbit') });
  expect(html).toContain('Orbit');
  expect(html).toContain('data-agent-project="Studio"');
  expect(html).toContain('data-running="0"');
  expect(html).toContain('Activity unknown');
  expect(html).not.toContain('data-org-state=');
});

test('a request for input stays visible without being counted as running or idle', () => {
  const title = '[ ! ] Action Required | Approve the change';
  for (const state of ['working', 'idle', 'running']) {
    const waiting = session('blocked', state, { title });
    expect(isRunningSession(waiting)).toBe(false);
    const html = render([waiting]);
    expect(html).toContain('data-running="0"');
    expect(html).toContain('data-idle="0"');
    expect(html).toContain('data-agent-state="waiting"');
    expect(html).toContain('1 waiting');
    expect(html).toContain('>Action required<');
    expect(waiting.state).toBe(state);
  }
  expect(agentProjects([session('gone', 'ended', { title })]).projects).toEqual([]);
  expect(agentProjects([session('one', 'working'), session('two', 'working', { title })]).running).toBe(1);
});

test('blocked projects stay reachable ahead of active projects, including on a busy canvas', () => {
  const projects = ['one', 'two', 'three', 'four', 'five'].map(project => session(project, 'running', {project}));
  const pending = session('review', 'working', {project:'Review', title:'[ ! ] Action Required | Review the deploy'});
  expect(agentProjects([...projects, pending]).projects[0]!.name).toBe('Review');
  expect(render([pending])).toContain('1 needs input');
});
