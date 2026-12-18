import { MACHINE_LABELS, type Machine, type MachineInventory, type MiosaUsageResult } from '../../shared/machines';
import type { DisplayMachine } from './vm-names';

export const MACHINE_DRAG = 'application/x-founderos-machine';

export function visibleBilling(report: MiosaUsageResult | undefined, account: string | null): MiosaUsageResult | undefined {
  return report?.ok && account && report.account !== account
    ? { ok: false, error: 'MIOSA account changed. Refresh to read the new balance.' }
    : report;
}

type Readings = {
  account: string | null;
  confirmed: number;
  inventory?: MachineInventory;
  billing?: MiosaUsageResult;
  retry?: 'inventory' | 'billing';
};
type Read = { id: number } & ({ inventory: MachineInventory } | { billing: MiosaUsageResult });

/** Order confirmations by request start. A failed read says nothing about identity. */
export function machineRead(previous: Readings, read: Read): Readings {
  const channel = 'inventory' in read ? 'inventory' : 'billing';
  const incoming = 'inventory' in read ? read.inventory : read.billing;
  const current = previous[channel];
  if (read.id < previous.confirmed && incoming.ok && incoming.account && incoming.account !== previous.account &&
      current?.ok && current.account === previous.account) return previous;
  const next = { ...previous };
  if (next.retry === channel) next.retry = undefined;
  if (incoming.ok && incoming.account && read.id > next.confirmed) {
    next.confirmed = read.id;
    next.account = incoming.account;
  }
  if ('inventory' in read) next.inventory = read.inventory;
  else next.billing = read.billing;
  if (next.inventory?.ok && next.inventory.account && next.inventory.account !== next.account) {
    next.inventory = { ...next.inventory, account: null, machines: next.inventory.machines.filter(m => m.source !== 'miosa') };
    // If even the billing retry disagrees, wait for normal polling instead of bouncing between reads.
    next.retry = previous.retry === 'billing' ? undefined : 'inventory';
  }
  if (next.billing?.ok && next.billing.account !== next.account) {
    next.billing = visibleBilling(next.billing, next.account);
    next.retry = 'billing';
  }
  return next;
}

/** A pending creation has no row yet. It belongs to the account that submitted it. */
export function sameAccount(machine: Machine | undefined, opened: string | null, current: string | null) {
  return opened === current || (!!machine && machine.source !== 'miosa');
}

export function machineRows(all: DisplayMachine[], kind: Machine['kind'], query: string) {
  const text = query.trim().toLowerCase();
  return all.filter(m => m.kind === kind && [m.name, m.providerName, MACHINE_LABELS[m.source], m.state, m.detail]
    .some(label => label?.toLowerCase().includes(text)))
    .sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || a.name.localeCompare(b.name));
}

export const canPlace = (key: string, full: boolean, placed: string[]) => !full || placed.includes(key);

/** An inventory outage must not unmount a working console. Never retain preview pixels or power actions. */
export function machineForCard(current: Machine | undefined, connected: Machine | undefined, inventory?: MachineInventory): Machine | undefined {
  if (current || !connected?.console) return current;
  if (inventory?.ok && !inventory.offline.includes(connected.source)) return;
  return { ...connected, state: 'unknown', powers: [], preview: false };
}

export function creationBlocked(account: string, current: string | null, full: boolean) {
  if (account !== current) return 'Account changed or unavailable. Go back and check your MIOSA account.';
  return full ? 'Canvas full. Close a card to add another.' : '';
}

export function machineTone(state: Machine['state']) {
  if (state === 'running') return 'ok';
  if (state === 'error') return 'err';
  if (state === 'starting' || state === 'stopping' || state === 'paused') return 'warn';
}
