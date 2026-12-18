import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Machine, MachineInventory, MiosaUsageResult } from '../src/shared/machines';
import { tokenBalance } from '../src/renderer/machines/balance';
import { ComputersTab, MiosaMeter } from '../src/renderer/machines/ComputersTab';

const account = 'a'.repeat(64);
const usage = {
  ok: true, account, plan: 'Pro', month: '2026-12', fetchedAt: '2026-12-01T00:01:01Z',
  balanceCredits: 60.25, monthCredits: 45, activeVMs: 7, activeSandboxes: 15,
  tokensIn: 12500, tokensOut: 3500, aiCredits: 4, tokenLimit: null,
} satisfies MiosaUsageResult;
const machine: Machine = {
  key: 'a', name: 'Studio', source: 'miosa', kind: 'vm', state: 'running', powers: ['stop'], console: false, preview: true,
};
const rows: Machine[] = [
  machine, { ...machine, key: 'b', name: 'Builder', kind: 'sandbox', source: 'docker', detail: 'Preview', powers: ['pause'] },
  { ...machine, key: 'c', name: 'Offline', state: 'stopped', source: 'colima', powers: ['start'] },
];
const state = {
  active:true, account, byKey:new Map(rows.map(m => [m.key,m])),
  billing: usage as MiosaUsageResult | undefined, billingLoading: false,
  inventory: { ok: true, machines: rows, offline: [], account } as MachineInventory,
  rows, placed: ['a'], full: false, allowed: (key: string): boolean => !state.full || state.placed.includes(key),
};
vi.mock('../src/renderer/machines/Machines', () => ({ useMachines: () => state }));
vi.mock('../src/renderer/api', () => ({ founderos: {} }));
beforeEach(() => { state.billing = usage; state.full = false; state.billingLoading = false; });
const page = () => renderToStaticMarkup(createElement(ComputersTab));
test('running VMs have a dedicated edit action even on a full canvas, separate from power and sandbox actions', () => {
  state.full = true;
  const html = page();
  expect(html.match(/data-machine-edit="[^"]+"/g)).toEqual(['data-machine-edit="a"']);
  expect(html).toContain('aria-label="Edit Studio"');
  expect(html.match(/<button [^>]+data-machine-edit="a"[^>]*>/)?.[0]).not.toContain('disabled=""');
});
test('launching into Live opens the grid directly without changing a regular launch', () => {
  const html = renderToStaticMarkup(createElement(ComputersTab,{startLive:true}));
  expect(html).toContain('data-computers-filter="live" aria-pressed="true"');
  expect(html).toContain('data-live-machines');
  expect(html).not.toContain('data-miosa-tokens');
  expect(page()).toContain('data-computers-filter="running" aria-pressed="true"');
});
const sidebar = (compact = false) => renderToStaticMarkup(createElement(MiosaMeter, { compact, onOpen() {} }));

test('Computers and Live expose the account switch, timer and paused safety checks', () => {
  const previous=state.inventory;
  try {
    expect(page()).not.toContain('data-machine-auto-stop');
    state.inventory={ok:true, machines:rows, account, offline:[], autoStop:true};
    machine.idle=17;
    for (const html of [page(),renderToStaticMarkup(createElement(ComputersTab,{startLive:true}))]) {
      expect(html).toMatch(/data-machine-auto-stop[^>]+aria-checked="true"/);
      expect(html).toContain('30 min idle');
      expect(html).toContain('17 of 30 min idle');
      expect(html).toContain('while FounderOS is open');
      expect(html.match(/data-machine-idle=/g)).toHaveLength(1);
    }
    machine.idle='unknown';
    expect(page()).toContain('Idle unverified');
    machine.idle='failed';
    expect(page()).toContain('Stop unconfirmed');
    delete machine.idle;
    state.inventory.autoStop=false;
    expect(page()).toMatch(/data-machine-auto-stop[^>]+aria-checked="false"/);
    state.inventory={ok:true,machines:[],account:null,offline:['miosa'],savedIdleAccount:account};
    expect(page()).toMatch(/data-machine-auto-stop[^>]+aria-checked="true"/);
    expect(page()).toContain('Checks paused');
  } finally { delete machine.idle; state.inventory=previous; }
});

test('estimates remaining tokens from AI credits only, and clamps a depleted balance', () => {
  expect(tokenBalance(usage)).toEqual({ used: 16000, left: 241000, mode: 'estimated', rate: 4000 });
  expect(tokenBalance({ ...usage, balanceCredits: -1 }).left).toBe(0);
  for (const bad of [{ aiCredits: 0 }, { aiCredits: null }, { balanceCredits: null }, { tokensIn: null },
    { tokensOut: null }, { tokensIn: 0, tokensOut: 0 }, { aiCredits: 1e-200 }, { aiCredits: Number.MIN_VALUE, balanceCredits: 0 },
    { tokensIn: Number.MAX_SAFE_INTEGER }]) {
    expect(tokenBalance({ ...usage, ...bad })).toMatchObject({ mode: 'unknown', left: null });
  }
});

test('fixed token limits take priority over credit projections and never underflow', () => {
  expect(tokenBalance({ ...usage, tokenLimit: 20000, aiCredits: null })).toEqual({ used: 16000, left: 4000, mode: 'exact' });
  expect(tokenBalance({ ...usage, tokenLimit: 100 })).toMatchObject({ left: 0, mode: 'exact' });
  expect(tokenBalance({ ...usage, tokenLimit: 20000, tokensIn: null })).toMatchObject({ left: null, mode: 'unknown' });
});

test('separates organization billing and active counts from owner inventory, with running machines first', () => {
  const html = page();
  for (const value of ['MIOSA', 'Pro', 'December 2026', 'UTC', '60.25', '45', '4 AI credits', '16,000',
    '12,500 in', '3,500 out', '241K', 'data-miosa-tokens="estimated"', '4,000 tokens per AI credit', 'all remaining credits', 'Active in your organization',
    '7 VMs', '15 sandboxes', '1 VM', '1 sandbox', 'Studio', 'Builder', 'Docker', 'Preview']) expect(html).toContain(value);
  expect(html).toContain('data-computers-filter="running" aria-pressed="true"');
  expect(html).toContain('data-computers-filter="all"');
  expect(html).toContain('data-open-macs');
  expect(html).toContain('Mac VMs');
  expect(html).not.toContain('data-mac-vms');
  expect(html).toContain('data-computers-filter="live" aria-pressed="false"');
  expect(html).toMatch(/data-computers-search/);
  expect(html).toMatch(/data-computers-refresh/);
  expect(html.match(/data-computer-row=/g)).toHaveLength(2);
  expect(html).not.toMatch(/Offline|data-machine-action="start"|undefined|NaN|Infinity/);
  expect(html).toContain('aria-label="Stop Studio"');
  expect(html).toContain('aria-label="Pause Builder"');
  expect(html).not.toMatch(/Stop Builder|data-machine-confirm/);
});

test('the full canvas still lets the user locate existing cards while blocking new placements', () => {
  state.full = true;
  const html = page();
  expect(html).toContain('Canvas full');
  const actions = html.match(/<button [^>]+data-computer-place[^>]*>/g) ?? [];
  expect(actions.find(button => button.includes('"locate"'))).not.toContain('disabled=""');
  expect(actions.find(button => button.includes('"add"'))).toContain('disabled=""');
  expect(html.match(/<button [^>]*data-machine-action="pause"[^>]*>/)?.[0]).not.toContain('disabled=""');
});

test('sidebar and overview distinguish projected, confirmed and unavailable remaining tokens', () => {
  expect(sidebar()).toContain('60.25 credits');
  expect(sidebar()).toContain('Est. 241K tokens left');
  const small = sidebar(true);
  expect(small).toContain('title="');
  expect(small).toContain('60.25 credits');
  expect(small.replace(/<[^>]+>/g, '')).toBe('');
  state.billing = { ...usage, tokenLimit: 20000 };
  expect(page()).toContain('data-miosa-tokens="exact"');
  expect(page()).toContain('4,000');
  expect(page()).not.toContain('tokens per AI credit');
  expect(sidebar()).not.toContain('Est.');
  state.billing = { ...usage, aiCredits: 0 };
  expect(page()).toContain('data-miosa-tokens="unknown"');
  expect(page()).not.toMatch(/tokens per AI credit|NaN|Infinity/);
  expect(sidebar()).not.toMatch(/Est\.|NaN|Infinity|0 tokens left/);
  state.billing = { ok: false, error: 'Check your MIOSA sign-in.' };
  expect(page()).toContain('Check your MIOSA sign-in.');
  expect(page()).toContain('Builder');
  expect(sidebar()).not.toContain('60.25');
  state.billing = undefined;
  state.billingLoading = true;
  expect(page()).toContain('Loading');
});
