import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Machine, MachineInventory, MachinePreview } from '../src/shared/machines';
import type { SandboxActivity } from '../src/shared/sandbox-activity';
import { MachineBody } from '../src/renderer/machines/MachineBody';
import { LiveMachines, SandboxStats, observeLive } from '../src/renderer/machines/LiveMachines';

const vm: Machine = {
  key: 'a', name: 'Studio', source: 'miosa', kind: 'vm', state: 'running', powers: ['stop'], console: false, preview: true,
};
const box: Machine = { ...vm, key: 'b', name: 'Builder', kind: 'sandbox', console: true, preview: false, powers: ['pause', 'stop'] };
const docker: Machine = { ...box, key: 'c', name: 'Local', source: 'docker', console: false, powers: ['pause'] };
const machines: Machine[] = [
  vm, box, docker,
  { ...vm, state: 'stopped', key: 'd' }, { ...box, state: 'paused', key: 'e' },
  { ...vm, key: 'f', preview: false }, { ...vm, source: 'lima', key: 'g' },
];
const state = {
  active: true, account: 'tenant', byKey: new Map(machines.map(m => [m.key, m])),
  inventory: { ok: true, machines, offline: [], account: 'tenant' } as MachineInventory,
  placed: [vm.key], allowed: (key: string) => key === vm.key,
  consoles: new Map<string, {machine: Machine; account: string}>(),
};
vi.mock('../src/renderer/machines/Machines', () => ({ useMachines: () => state }));
vi.mock('../src/renderer/api', () => ({ founderos: {} }));
vi.mock('../src/renderer/space/tiles/TerminalBody', () => ({ TerminalBody: () => 'terminal-mounted' }));
const canvas = (machineKey: string) => renderToStaticMarkup(createElement(MachineBody, { machineKey, active: true, focused: false }));
const grid = (rows = machines) => renderToStaticMarkup(createElement(LiveMachines, { machines: rows }));

test('a remounted machine card returns to its parked console only for the original account', () => {
  state.consoles.set(box.key, { machine: box, account: 'tenant' });
  try {
    expect(canvas(box.key)).toContain('terminal-mounted');
    state.consoles.set(box.key, { machine: box, account: 'other' });
    expect(canvas(box.key)).not.toContain('terminal-mounted');
  } finally { state.consoles.clear(); }
});

test('the live grid and placed cards offer VM editing without exposing it on sandbox consoles', () => {
  expect(grid().match(/data-machine-edit="[^"]+"/g)).toEqual(['data-machine-edit="a"']);
  expect(canvas(vm.key)).toContain('data-machine-edit="a"');
  expect(canvas(box.key)).not.toContain('data-machine-edit');
});

test('the canvas offers Live without opening, requiring or replacing a sandbox console', () => {
  expect(canvas(box.key)).toContain('data-machine-live');
  expect(canvas(box.key)).toContain('data-machine-console');
  expect(canvas(docker.key)).toContain('data-machine-live');
  expect(canvas(docker.key)).not.toMatch(/data-machine-console|terminal-mounted|data-preview-toggle/);
  expect(canvas('e')).not.toContain('data-machine-live');
  expect(canvas(vm.key)).toContain('data-preview-toggle');
  expect(canvas(vm.key)).not.toContain('data-machine-live');
});

test('the grid offers only running supported rows with explicit open and canvas controls', () => {
  const html = grid();
  expect(html.match(/data-live-machine="."/g)).toEqual(['data-live-machine="a"', 'data-live-machine="b"', 'data-live-machine="c"']);
  expect(html.match(/data-live-focus/g)).toHaveLength(3);
  expect(html.match(/data-live-open/g)).toHaveLength(1);
  expect(html).not.toMatch(/terminal-mounted|data-machine-confirm|data-machine-console/);
  expect(html).toContain('aria-label="Stop Studio"');
  expect(html).toContain('aria-label="Stop Builder"');
  expect(html).toContain('aria-label="Pause Builder"');
  expect(html).not.toContain('aria-label="Stop Local"');
  expect(html.match(/<button [^>]+data-live-place="locate"[^>]*>/)?.[0]).not.toContain('disabled=""');
  expect(html.match(/<button [^>]+data-live-place="add"[^>]*>/)?.[0]).toContain('disabled=""');
  expect(grid([box])).not.toMatch(/Studio|Local|Open desktop/);
  expect(grid([machines[3]!])).toContain('No running');
});

test('inventory failures are distinct from an empty set of running machines', () => {
  const previous = state.inventory;
  try {
    state.inventory = { ok: false, error: 'Inventory unavailable.' };
    expect(grid()).toContain('Inventory unavailable.');
    expect(grid()).not.toMatch(/No running|Studio|Builder|Local/);
  } finally {
    state.inventory = previous;
  }
});

test('a different account, missing rows, an offline source and an inactive surface all suppress live data', () => {
  try {
    state.account = 'other';
    expect(grid()).not.toMatch(/Studio|Builder/);
    expect(grid()).toContain('Local');
    expect(canvas(vm.key)).not.toContain('data-preview-toggle');
    state.account = 'tenant';
    state.byKey.delete(vm.key);
    expect(grid([vm])).not.toContain('Studio');
    if (state.inventory.ok) state.inventory.offline.push('miosa');
    expect(grid()).not.toContain('Builder');
    expect(canvas(box.key)).not.toContain('data-machine-live');
    state.active = false;
    expect(grid()).not.toContain('data-live-machine="');
  } finally {
    state.active = true;
    state.account = 'tenant';
    state.byKey.set(vm.key, vm);
    if (state.inventory.ok) state.inventory.offline.length = 0;
  }
});

const sample: Extract<SandboxActivity, { ok: true }> = {
  ok: true, sampledAt: '2026-12-14T21:00:00Z', live: true, processCount: 200, truncated: true,
  cpuPercent: null, memoryBytes: null, memoryLimitBytes: null,
  processes: [{ name: 'node', cpuPercent: 120.6, memoryBytes: 12 * 1024 ** 2 }, { name: 'bash', cpuPercent: null, memoryBytes: null }],
};
test('sandbox readings distinguish process samples, averages and totals, with no invented zero values', () => {
  const stats = (data = sample, source: Machine['source'] = 'miosa') =>
    renderToStaticMarkup(createElement(SandboxStats, { data, source })).replace(/<[^>]+>/g, ' ');
  const miosa = stats();
  for (const value of ['200+', 'node', 'bash', '120.6%', '12 MiB']) expect(miosa).toContain(value);
  expect(miosa).not.toMatch(/0%|0 B|undefined|NaN|Infinity/);
  const local = stats({ ...sample, cpuPercent: 0, memoryBytes: 64 * 1024 ** 2, memoryLimitBytes: 1024 ** 3 }, 'docker');
  for (const value of ['0%', '64 MiB', '1 GiB', 'Avg. CPU']) expect(local).toContain(value);
  expect(stats({ ...sample, live: false })).not.toMatch(/node|bash|120.6%/);
  expect(stats({ ...sample, processes: [], processCount: 0, truncated: false })).toContain('No processes');
});

describe('visible live reads', () => {
  const frame = { ok: true, image: 'data:image/jpeg;base64,test' } as const;
  function pendingFrame() {
    let resolve!: (value: MachinePreview) => void;
    const promise = new Promise<MachinePreview>(done => { resolve = done; });
    return { promise, resolve };
  }
  const visibility: ((visible: boolean) => void)[] = [];
  const cleanup: (() => void)[] = [];
  const watch = (read: () => Promise<MachinePreview>, publish = vi.fn()) => {
    cleanup.push(observeLive({} as Element, read, publish));
    return visibility.at(-1)!;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        visibility.push(isIntersecting => callback([{ isIntersecting }]));
      }
      observe() {}
      disconnect() {}
    });
  });
  afterEach(() => {
    cleanup.splice(0).forEach(stop => stop());
    visibility.length = 0;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test('a queued observer callback cannot restart polling after teardown', async () => {
    const read = vi.fn().mockResolvedValue(frame);
    const visible = watch(read);
    cleanup.pop()!();
    visible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('waits for intersection, pauses on document hide, discards late frames and resumes without overlap', async () => {
    const first = pendingFrame();
    const read = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(frame);
    const publish = vi.fn();
    const visible = watch(read, publish);
    await vi.advanceTimersByTimeAsync(30000);
    expect(read).not.toHaveBeenCalled();
    visible(true);
    for (const hidden of [true, false]) {
      Object.assign(document, { hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    }
    await vi.advanceTimersByTimeAsync(30000);
    expect(read).toHaveBeenCalledTimes(1);
    first.resolve({ ok: true, image: 'obsolete' });
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls.flat()).not.toContainEqual({ ok: true, image: 'obsolete' });
    expect(publish).toHaveBeenLastCalledWith(frame);
    visible(false);
    expect(publish).toHaveBeenLastCalledWith(null);
    await vi.advanceTimersByTimeAsync(30000);
    expect(read).toHaveBeenCalledTimes(2);
    visible(true);
    await vi.advanceTimersByTimeAsync(0);
    Object.assign(document, { hidden: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(publish).toHaveBeenLastCalledWith(null);
    await vi.advanceTimersByTimeAsync(30000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('two reads at most, remove hidden and unmounted tiles from the queue', async () => {
    const first = pendingFrame();
    const read = vi.fn().mockReturnValue(first.promise);
    const views = Array.from({ length: 5 }, () => watch(read));
    for (const visible of views) visible(true);
    expect(read).toHaveBeenCalledTimes(2);
    views[2]!(false);
    cleanup.pop()!();
    first.resolve(frame);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('expires a frame during a slow refresh and ignores completion after disposal', async () => {
    const next = pendingFrame();
    const read = vi.fn().mockResolvedValueOnce(frame).mockReturnValueOnce(next.promise);
    const publish = vi.fn();
    watch(read, publish)(true);
    await vi.advanceTimersByTimeAsync(15000);
    expect(publish).toHaveBeenLastCalledWith(null);
    cleanup.pop()!();
    next.resolve(frame);
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenLastCalledWith(null);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('clears failed frames, backs off to a cap and returns to normal cadence after recovery', async () => {
    const failure = { ok: false, error: 'Unavailable.' };
    const read = vi.fn().mockResolvedValueOnce(frame).mockRejectedValueOnce(new Error('internal'))
      .mockResolvedValueOnce(failure).mockResolvedValueOnce(failure).mockResolvedValueOnce(failure).mockResolvedValue(frame);
    const publish = vi.fn();
    watch(read, publish)(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(publish.mock.lastCall?.[0]).toMatchObject({ ok: false });
    expect(JSON.stringify(publish.mock.lastCall)).not.toContain('internal');
    for (const wait of [10000, 20000, 30000, 30000, 5000]) {
      const count = read.mock.calls.length;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(read).toHaveBeenCalledTimes(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(count + 1);
    }
    expect(publish).toHaveBeenLastCalledWith(frame);
    cleanup.pop()!();
    expect(vi.getTimerCount()).toBe(0);
  });
});
