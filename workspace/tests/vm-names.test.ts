import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Machine } from '../src/shared/machines';
import { machineRows } from '../src/renderer/machines/choices';
import { displayVM, loadVMNames, machineIdentity, saveVMName } from '../src/renderer/machines/vm-names';

const vm: Machine = {
  kind: 'vm', source: 'miosa', name: 'studio', key: 'a'.repeat(64),
  state: 'running', powers: ['stop'], console: false, preview: true,
};
const other = { ...vm, key: 'b'.repeat(64) };
let stored: string | null;
beforeEach(() => {
  stored = null;
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_: string, value: string) => { stored = value; },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

test('a VM display name survives a reload, follows the scoped key, and preserves the original name for search and power', () => {
  saveVMName(vm, '  Design Lab  ');
  const names = loadVMNames();
  const renamed = displayVM(vm, names);
  expect(renamed).toEqual({ ...vm, name: 'Design Lab', providerName: 'studio' });
  expect(machineIdentity(renamed)).toBe('Design Lab (studio)');
  expect(machineIdentity(other)).toBe('studio');
  expect(machineRows([renamed], 'vm', 'design')).toEqual([renamed]);
  expect(machineRows([renamed], 'vm', 'STUDIO')).toEqual([renamed]);
  expect(displayVM(other, names)).toBe(other);
  expect(displayVM({ ...vm, kind: 'sandbox' }, names).name).toBe('studio');
  expect(vm.name).toBe('studio');
  expect(stored).not.toMatch(/studio|miosa|stop/);
});

test('restoring the provider name removes only that override so future provider changes are visible', () => {
  saveVMName(vm, 'Design');
  saveVMName(other, 'Build');
  saveVMName(displayVM(vm, loadVMNames()), 'studio');
  const names = loadVMNames();
  expect(names).toEqual({ [other.key]: 'Build' });
  expect(displayVM({ ...vm, name: 'studio-2' }, names).name).toBe('studio-2');
});

test('a damaged entry cannot hide or overwrite other VMs and unreadable preferences cannot be blindly replaced', () => {
  stored = JSON.stringify({ [vm.key]: 'Design', [other.key]: '/private', bad: 'Ignore' });
  expect(loadVMNames()).toEqual({ [vm.key]: 'Design' });
  expect(saveVMName(other, 'Builder')).toEqual({ [vm.key]: 'Design', [other.key]: 'Builder' });
  const before = stored;
  vi.stubGlobal('localStorage', {
    getItem: () => { throw Error('Read blocked'); },
    setItem: (_: string, value: string) => { stored = value; },
  });
  expect(() => saveVMName(vm, 'New name')).toThrow();
  expect(stored).toEqual(before);
});

test('untrusted keys, private labels, control characters, reserved names and storage failures never report a successful edit', () => {
  for (const value of [' ', 'manychat', 'ManyChat', 'sk-private', '/private/file', 'a'.repeat(65), 'a\nb', 'a\u202eb']) {
    expect(() => saveVMName(vm, value)).toThrow();
  }
  expect(() => saveVMName({ ...vm, key: '__proto__' }, 'My VM')).toThrow();
  expect(stored).toBeNull();
  stored = '{broken';
  expect(loadVMNames()).toEqual({});
  stored = JSON.stringify({ [vm.key]: 'sk-private' });
  expect(loadVMNames()).toEqual({});
  vi.stubGlobal('localStorage', undefined);
  expect(loadVMNames()).toEqual({});
  expect(() => saveVMName(vm, 'My VM')).toThrow();
});
