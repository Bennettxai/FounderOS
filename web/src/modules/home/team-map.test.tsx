import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateForEvent } from '@/api/events';
import { setWorkspaceId } from '@/api/workspace';
import { CanvasEngine, MemoryTransport } from '@/canvas';
import { rendererFor } from '@/canvas/kinds/registry';
import { KINDS } from '@/canvas/testing/kinds';
import { TooltipProvider } from '@/components/ui/tooltip';
import { MODULES_KEY } from '@/lib/modules';
import { SESSION_KEY } from '@/lib/session';
import { agentsQuery } from '@/modules/agents/api';
import { RosterScreen } from '@/modules/agents/roster';
import { AddWindowMenu } from '@/modules/work/add-menu';
import '@/modules/work/session';
import { richHome, teamGraph } from '../../../tests/e2e/mocks/home';
import { teamGraphQuery } from './api';
import { TeamCard, TeamMap } from './team-map';

const graph = teamGraph([
  { id: 'sales', name: 'Sales', agents: 4, running: 1 },
  { id: 'ops', name: 'Ops', agents: 3, running: 1 },
  { id: 'content', name: 'Content', agents: 2 },
]);

function mount(ui: ReactNode, enabled = true) {
  vi.stubGlobal('IntersectionObserver', undefined);
  setWorkspaceId('workspace');
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  qc.setQueryData(SESSION_KEY, { user: { id: 'one' } });
  qc.setQueryData(MODULES_KEY, { agents: enabled });
  qc.setQueryData(agentsQuery.queryKey, []);
  qc.setQueryData(teamGraphQuery.queryKey, graph);
  const router = createRouter({ routeTree: createRootRoute({ component: () => ui }), history: createMemoryHistory({ initialEntries: ['/?view=grid'] }) });
  render(<QueryClientProvider client={qc}><TooltipProvider><RouterProvider router={router} /></TooltipProvider></QueryClientProvider>);
  return { qc, router };
}

afterEach(() => {
  cleanup();
  setWorkspaceId(null);
  document.documentElement.removeAttribute('data-motion');
});

describe('team map', () => {
  it('focuses a department, labels members, and restores keyboard focus on Escape', async () => {
    const { router } = mount(<TeamCard section={richHome().sections.team} tier="wide" />);
    const canvas = await screen.findByTestId('team-canvas');
    const sales = within(canvas).getByRole('button', { name: 'Focus Sales' });
    fireEvent.click(sales);
    const back = screen.getByRole('button', { name: 'All departments' });
    expect(document.activeElement).toBe(back);
    expect(canvas.querySelectorAll('[data-hit][data-kind="agent"]')).toHaveLength(4);
    const running = within(canvas).getByRole('link', { name: 'Sales agent 1, Running' });
    expect(running.textContent).toContain('Sales agent 1');
    fireEvent.keyDown(back, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(running);
    fireEvent.keyDown(running, { key: 'Escape' });
    expect(document.activeElement).toBe(within(canvas).getByRole('button', { name: 'Focus Sales' }));
    fireEvent.click(within(canvas).getByRole('link', { name: 'Sales agent 1, Running' }));
    await waitFor(() => expect(router.history.location.href).toBe('/agents?agent=sales-0'));
  });

  it('updates activity without motion and without losing the current department', async () => {
    document.documentElement.dataset.motion = 'reduced';
    const { qc } = mount(<TeamCard section={richHome().sections.team} tier="medium" />);
    const canvas = await screen.findByTestId('team-canvas');
    expect(canvas.querySelectorAll('path[data-active]')).toHaveLength(4);
    expect(canvas.querySelector('animateMotion')).toBeNull();
    fireEvent.click(within(canvas).getByRole('button', { name: 'Focus Sales' }));
    act(() => { qc.setQueryData(teamGraphQuery.queryKey, teamGraph([{ id: 'sales', name: 'Sales', agents: 4 }])); });
    await waitFor(() => expect(canvas.querySelectorAll('path[data-active]')).toHaveLength(0));
    expect(within(canvas).getByRole('link', { name: 'Sales agent 1, Idle' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All departments' })).toBeTruthy();
  });

  it.each(['agents', 'compute', 'settings'] as const)('invalidates the map on %s events', async topic => {
    const qc = new QueryClient();
    qc.setQueryData(teamGraphQuery.queryKey, graph);
    await invalidateForEvent(qc, { topic, id: 'event', at: '', type: 'updated' });
    expect(qc.getQueryState(teamGraphQuery.queryKey)?.isInvalidated).toBe(true);
  });

  it('retains the small-screen department list', async () => {
    mount(<TeamCard section={richHome().sections.team} tier="narrow" />);
    expect((await screen.findByTestId('team-list')).textContent).toContain('4 agents · 1 running');
    expect(screen.queryByTestId('team-canvas')).toBeNull();
    expect(screen.getByRole('link', { name: 'Open the full map' }).getAttribute('href')).toBe('/agents?tab=map');
  });

  it('keeps navigation inside the workspace for unassigned agents and unexpected department links', async () => {
    const { qc } = mount(<TeamCard section={richHome().sections.team} tier="narrow" />);
    const data = teamGraph([{ id: 'ops', name: 'Ops', agents: 1 }]);
    data.nodes.find(n => n.kind === 'department')!.data.href = 'https://example.invalid';
    data.nodes.push({ id: 'agent:solo', label: 'Solo', kind: 'agent', status: 'idle', data: {} });
    act(() => { qc.setQueryData(teamGraphQuery.queryKey, data); });
    const list = await screen.findByTestId('team-list');
    expect(within(list).getByRole('link', { name: /Ops/ }).getAttribute('href')).toBe('/agents?dept=ops');
    expect(within(list).getByRole('link', { name: /No department/ }).getAttribute('href')).toBe('/agents');
  });

  it('keeps a department’s chosen colour after focusing, and a useful label when motion is off', async () => {
    const { qc } = mount(<TeamMap />);
    const data = teamGraph([{ id: 'ops', name: 'Ops', agents: 1, running: 1 }]);
    data.nodes.find(n => n.kind === 'department')!.data.colour_token = 'chart-7';
    act(() => { qc.setQueryData(teamGraphQuery.queryKey, data); });
    const canvas = await screen.findByTestId('team-canvas');
    fireEvent.click(within(canvas).getByRole('button', { name: 'Focus Ops' }));
    expect(canvas.querySelector('path[data-active]')).toBeTruthy();
    expect(canvas.querySelector('animateMotion')).toBeTruthy();
    expect(within(canvas).getByRole('link', { name: 'Ops agent 1, Running' }).getAttribute('href')).toBe('/?view=grid&agent=ops-0');
    const idle = teamGraph([{ id: 'ops', name: 'Ops', agents: 1 }]);
    idle.nodes.find(n => n.kind === 'department')!.data.colour_token = 'chart-7';
    act(() => { qc.setQueryData(teamGraphQuery.queryKey, idle); });
    await waitFor(() => expect(canvas.querySelector('path[data-active]')).toBeNull());
    expect(canvas.querySelector('path.kg-edge')?.getAttribute('style')).toContain('--chart-7');
  });

  it('opens the expanded map from Home and keeps the roster available on Agents', async () => {
    mount(<TeamCard section={richHome().sections.team} tier="wide" />);
    expect((await screen.findByText('Open the full map')).getAttribute('href')).toBe('/agents?tab=map');
    cleanup();
    mount(<RosterScreen search={{ tab: 'map' }} onSearch={() => {}} />);
    expect((await screen.findByRole('tab', { name: 'Map' })).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Roster' })).toBeTruthy();
    expect(await screen.findByTestId('team-canvas')).toBeTruthy();
  });

  it('hides cached map data and the Agents shortcut when the module is off', async () => {
    mount(<TeamCard section={richHome().sections.team} tier="wide" />, false);
    expect(await screen.findByText('Agents is turned off.')).toBeTruthy();
    expect(screen.queryByTestId('team-canvas')).toBeNull();
    expect(screen.queryByText('Open the full map')).toBeNull();
  });

  it('offers the native window under Widgets only while Agents is enabled', async () => {
    const engine = new CanvasEngine({ spaceId: 'space', kinds: KINDS, transport: new MemoryTransport({ kinds: KINDS }) });
    const { qc } = mount(<AddWindowMenu engine={engine} open onOpenChange={() => {}} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Widgets' }));
    expect(await screen.findByRole('button', { name: 'Agents' })).toBeTruthy();
    act(() => { qc.setQueryData(MODULES_KEY, { agents: false }); });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Agents' })).toBeNull());
    engine.dispose();
  });

  it('opens the active workspace’s map from Work and respects the Agents switch', async () => {
    setWorkspaceId('workspace');
    const renderer = rendererFor('agents');
    expect(renderer?.create).toBeDefined();
    const spec = await renderer!.create!(undefined);
    expect(spec.ref).toEqual({ type: 'agents', id: 'workspace' });
    const Live = renderer!.Live;
    const win = { ...spec, kind: 'agents' as const, id: 'window', space_id: 'space', rect: { x: 0, y: 0, w: 800, h: 800 }, z: 'a', group_id: null, state: 'normal' as const, locked: false, version: 1 };
    const { qc } = mount(<Live win={win} level="hot" active provideSnapshot={() => () => {}} />);
    const canvas = await screen.findByTestId('team-canvas');
    expect(within(canvas).getByRole('link', { name: 'Ops agent 1, Running' }).textContent).toContain('Ops agent 1');
    act(() => { qc.setQueryData(MODULES_KEY, { agents: false }); });
    await waitFor(() => expect(screen.queryByTestId('team-canvas')).toBeNull());
    act(() => { setWorkspaceId('other'); qc.setQueryData(MODULES_KEY, { agents: true }); });
    expect(await screen.findByText('This map is unavailable in this workspace.')).toBeTruthy();
  });
});
