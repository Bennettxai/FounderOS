import { z } from 'zod';
import { MachineKeySchema, type Machine } from '../../shared/machines';
import { usageLabel } from '../../shared/usage-label';

const storageKey = 'founderos.vm-names.v1';
export const vmDisplayName = z.string().trim().min(1).max(64).refine(name =>
  usageLabel(name, '') === name && !/[\p{Cf}\p{Zl}\p{Zp}]/u.test(name) && name.toLowerCase() !== 'manychat');
type VMLabel = Pick<Machine, 'key' | 'name'> & { providerName?: string };
export type DisplayMachine = Machine & VMLabel;

function readNames() {
  const stored = localStorage.getItem(storageKey);
  const names: Record<string, string> = {};
  try {
    for (const [key, label] of Object.entries(JSON.parse(stored ?? '{}'))) {
      const name = vmDisplayName.safeParse(label);
      if (name.success && MachineKeySchema.safeParse(key).success) names[key] = name.data;
    }
  } catch { /* A malformed preference can be replaced on the next save. */ }
  return names;
}

export function loadVMNames(): Record<string, string> {
  try { return readNames(); }
  catch { return {}; }
}

// Only the opaque, provider-scoped key and a user-entered label belong in preferences.
export function saveVMName(vm: VMLabel, value: string) {
  const key = MachineKeySchema.parse(vm.key);
  const next = readNames();
  if (value.trim() === (vm.providerName ?? vm.name)) delete next[key];
  else next[key] = vmDisplayName.parse(value);
  localStorage.setItem(storageKey, JSON.stringify(next));
  return next;
}

export function displayVM<T extends VMLabel & { kind?: Machine['kind'] }>(vm: T, labels: Record<string, string>): T & VMLabel {
  const name = labels[vm.key];
  return name && vm.kind !== 'sandbox' && name !== vm.name ? { ...vm, providerName: vm.name, name } : vm;
}

export function machineIdentity(vm: VMLabel) {
  return vm.providerName ? vm.name + ' (' + vm.providerName + ')' : vm.name;
}
