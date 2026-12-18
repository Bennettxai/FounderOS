import { expect, test } from 'vitest';
import type { Machine } from '../src/shared/machines';
import { canPlace, machineRows, machineForCard, creationBlocked, visibleBilling, machineRead, sameAccount } from '../src/renderer/machines/choices';

const desktop: Machine = {
  key: 'a'.repeat(64), name: 'Desktop', kind: 'vm', source: 'miosa',
  state: 'stopped', powers: ['start'], console: false, preview: false,
};
const live: Machine = { ...desktop, key: 'b'.repeat(64), name: 'Studio', state: 'running', powers: ['stop'], preview: true };
const dev: Machine = { ...live, key: 'c'.repeat(64), name: 'dev', kind: 'sandbox', source: 'docker' };
const local: Machine = { ...desktop, key: 'd'.repeat(64), name: 'Laptop', source: 'colima' };
const inventory = [desktop, dev, local, live];

const report = {
  ok: true as const, account: 'org1', plan: 'enterprise', balanceCredits: 10, monthCredits: 20, tokensIn: 12, tokensOut: 2,
  aiCredits: 5, month: '2026-12', fetchedAt: '2026-12-14T22:10:00.000Z', tokenLimit: null, activeVMs: 0, activeSandboxes: 2,
};
const first = { ok: true as const, machines: inventory, account: 'org1', offline: [] };
const changed = { ...report, account: 'org2' };
const start = { account: null, confirmed: 0 };

test('billing from a different CLI account never appears beside the current inventory', () => {
  expect(visibleBilling(report, 'org2')).toMatchObject({ ok: false });
  expect(visibleBilling(report, 'org1')).toBe(report);
  expect(visibleBilling(report, null)).toBe(report);
  expect(visibleBilling(undefined, 'org1')).toBeUndefined();
});

test('a newly verified billing account revokes old machines, placement and creation before the next list', () => {
  const old = machineRead(start, { id: 1, inventory: first });
  const switched = machineRead(old, { id: 3, billing: changed });
  expect(switched.account).toBe('org2');
  expect(switched.billing).toBe(changed);
  expect(switched.inventory).toEqual({ ...first, account: null, machines: [dev, local] });
  expect(switched.retry).toBe('inventory');
  expect(sameAccount(live, old.account, switched.account)).toBe(false);
  expect(sameAccount(undefined, old.account, switched.account)).toBe(false);
  expect(sameAccount(dev, old.account, switched.account)).toBe(true);
  const late = machineRead(switched, { id: 2, inventory: first });
  expect(late.inventory).toEqual(switched.inventory);
  expect(late.billing).toBe(changed);
  const healthy = machineRead(switched, { id: 4, inventory: { ...first, account: changed.account, machines: [local] } });
  expect(machineRead(healthy, { id: 2, inventory: first })).toEqual(healthy);
});

test('a newer list keeps its healthy rows while replacing stale usage, including a late billing response', () => {
  const current = { ...first, account: 'org2', machines: [{ ...desktop, name: 'New profile' }] };
  const old = machineRead(start, { id: 1, billing: report });
  const switched = machineRead(old, { id: 3, inventory: current });
  expect(switched.inventory).toBe(current);
  expect(switched.billing).toMatchObject({ ok: false });
  expect(switched.retry).toBe('billing');
  const late = machineRead(switched, { id: 2, billing: report });
  expect(late.inventory).toBe(current);
  expect(late.billing).toMatchObject({ ok: false });
  const refreshed = machineRead(late, { id: 4, billing: changed });
  expect(refreshed.billing).toBe(changed);
  expect(refreshed.retry).toBeUndefined();
  expect(machineRead(refreshed, { id: 2, billing: report })).toEqual(refreshed);
});

test('conflicting providers invalidate unsafe rows without triggering an endless chain of retries', () => {
  const old = machineRead(start, { id: 1, inventory: first });
  const switched = machineRead(old, { id: 2, billing: changed });
  const retry = machineRead(switched, { id: 3, inventory: first });
  const checked = machineRead(retry, { id: 4, billing: changed });
  expect(checked.inventory).toMatchObject({ account: null, machines: [dev, local] });
  expect(checked.retry).toBeUndefined();
});

test('only a confirmed profile switch revokes the old cloud console during an inventory outage', () => {
  const cloud = { ...dev, source: 'miosa' as const, console: true, preview: false };
  const old = machineRead(start, { id: 1, inventory: first });
  const offline = machineRead(old, { id: 2, inventory: { ok: false, error: 'offline' } });
  expect(sameAccount(cloud, old.account, offline.account)).toBe(true);
  expect(machineForCard(undefined, cloud, offline.inventory)?.console).toBe(true);
  const switched = machineRead(offline, { id: 3, billing: changed });
  const down = machineRead(switched, { id: 4, billing: { ok: false, error: 'offline' } });
  expect(sameAccount(cloud, old.account, switched.account)).toBe(false);
  expect(sameAccount(cloud, old.account, down.account)).toBe(false);
  expect(sameAccount(dev, old.account, down.account)).toBe(true);
});

test('an unavailable provider cannot close an existing shell, enable new controls or retain a desktop preview', () => {
  const failed = { ok: false as const, error: 'offline' };
  const down = { ok: true as const, machines: [], account: null, offline: ['docker' as const] };
  const shell: Machine = { ...dev, console: true, preview: false };
  const fallback = { ...shell, state: 'unknown', powers: [] };
  expect(machineForCard(undefined, shell, failed)).toEqual(fallback);
  expect(machineForCard(undefined, shell, down)).toEqual(fallback);
  expect(machineForCard(undefined, live, failed)).toBeUndefined();
  expect(machineForCard(undefined, undefined, down)).toBeUndefined();
  expect(machineForCard(undefined, shell, { ...down, offline: [] })).toBeUndefined();
  expect(machineForCard(desktop, undefined, down)).toEqual(desktop);
});

test('a creation form stays bound to the account where it was opened', () => {
  expect(creationBlocked('org1', 'org2', false)).toMatch(/account/i);
  expect(creationBlocked('org1', null, false)).toMatch(/account/i);
  expect(creationBlocked('org1', 'org1', true)).toMatch(/full/i);
  expect(creationBlocked('org1', 'org1', false)).toBe('');
});

test('the left picker separates environments, shows live ones first, searches state, name and source', () => {
  expect(machineRows(inventory, 'vm', '')).toEqual([live, desktop, local]);
  expect(machineRows(inventory, 'vm', '  CoLIMA ')).toEqual([local]);
  expect(machineRows(inventory, 'vm', 'stopp')).toEqual([desktop, local]);
  expect(machineRows(inventory, 'sandbox', 'DEV')).toEqual([dev]);
  expect(machineRows(inventory, 'sandbox', 'studio')).toEqual([]);
  expect(inventory[0]).toBe(desktop);
});

test('a full canvas still allows revisiting or moving one existing machine', () => {
  expect(canPlace(live.key, true, [live.key])).toBe(true);
  expect(canPlace(local.key, true, [live.key])).toBe(false);
  expect(canPlace(local.key, false, [live.key])).toBe(true);
});
