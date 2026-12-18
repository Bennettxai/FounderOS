import { expect, test } from 'vitest';
import { MacHostResultSchema, MacSaveSchema, macLimits, macName } from '../src/shared/mac-vms';

const sample = {
  ok: true, host: 'local', ramGiB: 48, cpus: 18, freeDiskGiB: 64, usedGiB: 8, usedCpus: 4,
  installed: true, version: '26.5', busy: false, vms: [],
} as const;
const create = { action: 'create', host: 'local', name: 'build-1', cpus: 4, ramGiB: 8 };
const resize = { action: 'resize', host: 'mini', key: 'f'.repeat(64), cpus: 4, ramGiB: 12 };

test('only admits whole Mac allocations and fixed destinations without shell arguments', () => {
  for (const good of [create, resize]) expect(MacSaveSchema.parse(good)).toEqual(good);
  for (const name of ['--help','../dev','x;y','runner.yml','a b','one\n','a'.repeat(25),'sk-abc','manychat']) {
    expect(macName.safeParse(name).success).toBe(false);
  }
  for (const bad of [{ cpus: 1 }, { ramGiB: 3 }, { cpus: 3.5 }, { ramGiB: 6.5 }, { host: 'remote' },
    { alias: 'host' }, { template: 'linux' }, { image: 'url' }, { action: 'delete' }]) {
    expect(MacSaveSchema.safeParse({ ...create, ...bad }).success).toBe(false);
  }
  expect(MacSaveSchema.safeParse({ ...resize, name: 'other' }).success).toBe(false);
  expect(MacSaveSchema.safeParse({ ...resize, key: 'unknown' }).success).toBe(false);
});

test('subtracts allocations on the chosen host and leaves at least 8 GiB and two CPU cores for macOS', () => {
  expect(macLimits(sample)).toEqual({ maxGiB: 32, maxCpus: 12 });
  expect(macLimits({ ...sample, ramGiB: 24, cpus: 12 })).toEqual({ maxGiB: 8, maxCpus: 6 });
  expect(macLimits({ ...sample, ramGiB: 16, cpus: 4 })).toEqual({ maxGiB: 0, maxCpus: 0 });
  expect(MacHostResultSchema.parse(sample)).toEqual(sample);
  for (const bad of [{ ramGiB: 0 }, { cpus: -1 }, { busy: 'true' }, { version: 'secret' }, { alias: 'private' }])
    expect(MacHostResultSchema.safeParse({ ...sample, ...bad }).success).toBe(false);
});
