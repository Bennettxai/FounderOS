import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMachines } from '../src/main/machines/service';
import type { Exec } from '../src/main/exec';
import { MachineInventorySchema, MachineRequestSchema } from '../src/shared/machines';

let dir: string;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-15T14:00:00Z') });
  dir = mkdtempSync(join(tmpdir(), 'bos-idle-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const id = (n: number) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const tenant = id(1),
  user = id(2);
const vm = {
  tenant_id: tenant,
  owner_user_id: user,
  id: id(3),
  kind: 'computer',
  name: 'Desk',
  state: 'active',
  running: true,
};
const box = { ...vm, id: id(4), kind: 'sandbox', name: 'Dev', state: 'running' };
const minute = 60_000;
const tick = (minutes: number) => vi.advanceTimersByTimeAsync(minutes * minute);

function fixture() {
  const file = join(dir, 'miosa-idle-account');
  const state = {
    devices: [vm, box],
    user,
    offline: false,
    busy: false,
    connected: false,
    failStop: false,
    afterCheck: undefined as undefined | (() => Promise<void>),
    nextUser: '',
    runs: 0,
    worker: false,
    queued: false,
    alwaysOn: false,
  };
  const writes: string[][] = [];
  const exec = vi.fn<Exec>(async (_, args) => {
    const ago = (n: number) => new Date(Date.now() - n * 1000).toISOString();
    const json = (data: unknown) => JSON.stringify({ data });
    let out = '';
    if (args[0] === 'whoami') out = json({ id: tenant, user: { id: state.user } });
    if (args[0] === 'device') out = json(state.devices);
    if (args[1] === 'get')
      out = json({
        ...vm,
        status: 'active',
        ready: true,
        agent_status: 'idle',
        agent_session_id: null,
        always_on: state.alwaysOn,
        persist_disk: 'full',
      });
    if (args[0] === 'api')
      out = JSON.stringify(
        args[2]!.includes('/computers/')
          ? {
              computer_id: vm.id,
              resources: { available: true },
              current: { cpu_percent: 0, uptime_sec: 3600 },
              series: { cpu_percent: [{ t: ago(33), v: 0 }] },
            }
          : {
              id: box.id,
              owner_id: user,
              tenant_id: tenant,
              state: 'running',
              always_on: false,
              host_reachable: true,
              started_at: ago(3600),
              last_activity_at: ago(3500),
              persistent: true,
              ready: true,
              services: [],
              deletion_pending: false,
              checkpoint_pending: false,
            },
      );
    if (args[0] === 'top')
      out = json({
        sandbox_id: box.id,
        live: true,
        sampled_at: ago(1),
        sandbox_state: 'running',
        processes: [{ command: state.busy ? 'node' : 'systemd', cpu_percent: 0 }],
      });
    if (args[0] === 'run') {
      state.runs++;
      out = json(state.queued && args.includes('queued') ? [{}] : []);
    }
    if (args[1] === 'exec') {
      if (state.nextUser) state.user = state.nextUser;
      if (state.afterCheck) await state.afterCheck();
      out = state.worker ? 'busy\n' : 'idle\n';
    }
    if (args.includes('stop') || args.includes('pause')) {
      writes.push([...args]);
      out = json({});
    }
    if (!out) throw Error('unexpected CLI operation');
    const code = state.offline || (args.includes('stop') && state.failStop) ? 1 : 0;
    return { code, stdout: Buffer.from(out), stderr: 'private', timedOut: false, overflow: false, error: null };
  });
  const create = () =>
    createMachines({
      exec,
      home: dir,
      isExecutable: (file) => file === '/bin/miosa',
      pathValue: async () => '/bin',
      open: async () => {},
      idle: { file, hasConsole: () => state.connected },
    });
  const service = create();
  const list = async () => {
    const result = MachineInventorySchema.parse(await service.list());
    if (!result.ok) throw Error(result.error);
    return result;
  };
  const toggle = async (on: boolean) =>
    service.act(
      MachineRequestSchema.parse({
        key: (await list()).account,
        action: on ? 'auto-stop-on' : 'auto-stop-off',
      }),
    );
  return { state, file, list, toggle, writes, exec, service, create };
}

test('a saved account can opt in and out and another login cannot inherit its authority', async () => {
  const f = fixture();
  expect((await f.list()).autoStop).toBe(false);
  await tick(35);
  expect(f.state.runs).toBe(0);
  const { account } = await f.list();
  expect(await f.service.act({ key: 'a'.repeat(64), action: 'auto-stop-on' })).toMatchObject({ ok: false });
  expect(await f.toggle(true)).toEqual({ ok: true });
  expect(readFileSync(f.file, 'utf8').trim()).toBe(account);
  expect(await f.create().list()).toMatchObject({ autoStop: true });
  f.state.user = id(5);
  expect((await f.list()).autoStop).toBe(false);
  await tick(35);
  expect(f.writes).toEqual([]);
  f.state.user = user;
  expect(await f.toggle(false)).toEqual({ ok: true });
  expect((await f.list()).autoStop).toBe(false);
  expect(await f.create().list()).toMatchObject({ autoStop: false });
});

test('a fresh 30 minutes stops only owned running MIOSA resources, using non-destructive commands once', async () => {
  const f = fixture();
  f.state.devices.push(
    { ...vm, id: id(5), name: 'manychat' },
    { ...box, id: id(6), owner_user_id: id(8) },
    { ...vm, id: id(7), state: 'stopped' },
    { ...box, id: id(8), state: 'paused' },
  );
  await f.toggle(true);
  await vi.advanceTimersByTimeAsync(30 * minute - 1);
  expect(f.writes).toEqual([]);
  expect((await f.list()).machines.filter((m) => m.state === 'running').map((m) => m.idle)).toEqual([29, 29]);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.writes).toHaveLength(2);
  expect(f.writes).toContainEqual(['computer', 'stop', vm.id, '--yes', '--json', '--org', tenant, '--retries', '0']);
  expect(f.writes).toContainEqual(['stop', box.id, '--json', '--org', tenant, '--retries', '0']);
  await tick(35);
  expect(f.writes).toHaveLength(2);
  expect((await f.list()).machines[0]?.idle).toBe('failed');
});

test('a connected console, active process, missing machine or provider error each starts a new full interval', async () => {
  const f = fixture();
  f.state.devices = [box];
  await f.toggle(true);
  for (const change of ['busy', 'connected', 'offline', 'missing'] as const) {
    await tick(29);
    expect(f.writes).toEqual([]);
    if (change === 'missing') f.state.devices = [];
    else f.state[change] = true;
    await tick(1);
    if (change === 'missing') f.state.devices = [box];
    else f.state[change] = false;
    await tick(1);
  }
  await tick(29);
  expect(f.writes).toEqual([]);
  await tick(1);
  expect(f.writes).toHaveLength(1);
});

test('a laptop sleep gap cannot count as confirmed idle', async () => {
  const f = fixture();
  f.state.devices = [box];
  await f.toggle(true);
  await tick(22);
  vi.setSystemTime(Date.now() + 35 * minute);
  await tick(30);
  expect(f.writes).toEqual([]);
  await tick(1);
  expect(f.writes).toHaveLength(1);
});

test.each(['owner', 'disabled', 'console', 'disappeared', 'queued', 'alwaysOn'] as const)(
  'final stop rechecks %s while the last sample is pending',
  async (reason) => {
    const f = fixture();
    f.state.devices = [vm];
    await f.toggle(true);
    await tick(29);
    f.state.afterCheck = async () => {
      if (reason === 'owner') f.state.user = id(10);
      if (reason === 'disabled') await f.toggle(false);
      if (reason === 'disappeared') f.state.devices = [];
      if (reason === 'console') f.state.connected = true;
      if (reason === 'queued') f.state.queued = true;
      if (reason === 'alwaysOn') f.state.alwaysOn = true;
    };
    await tick(1);
    expect(f.exec.mock.calls.some(([, args]) => args[1] === 'exec')).toBe(true);
    expect(f.writes).toEqual([]);
  },
);

test.each(['worker', 'queued'] as const)('a low-CPU %s at minute 29 resets the whole clock', async (field) => {
  const f = fixture();
  f.state.devices = [vm];
  await f.toggle(true);
  await tick(28);
  f.state[field] = true;
  await tick(1);
  f.state[field] = false;
  await tick(30);
  expect(f.writes).toEqual([]);
  await tick(1);
  expect(f.writes).toHaveLength(1);
});

test('turning off for the saved account is immediate even when MIOSA fails', async () => {
  const f = fixture();
  await f.toggle(true);
  const key = (await f.list()).account!;
  f.state.offline = true;
  expect(await f.list()).toMatchObject({ account: null, savedIdleAccount: key, offline: ['miosa'] });
  expect(await f.service.act({ key, action: 'auto-stop-off' })).toEqual({ ok: true });
  expect(readFileSync(f.file, 'utf8').trim()).toBe('');
  f.state.offline = false;
  await tick(31);
  expect(f.writes).toEqual([]);
});

test('a refresh during a short outage cancels the previous countdown between samples', async () => {
  const f = fixture();
  f.state.devices = [box];
  await f.toggle(true);
  await tick(29);
  f.state.offline = true;
  await f.list();
  f.state.offline = false;
  await tick(1);
  expect(f.writes).toEqual([]);
  expect((await f.list()).machines[0]?.idle).toBe(0);
});

test('inconsistent running flags keep a MIOSA computer out of automatic power', async () => {
  const f = fixture();
  f.state.devices = [{ ...vm, running: false }];
  await f.toggle(true);
  await tick(31);
  expect(f.writes).toEqual([]);
  expect((await f.list()).machines[0]).toMatchObject({ state: 'unknown', powers: [] });
});

test('an uncertain power request is surfaced instead of retried', async () => {
  const f = fixture();
  f.state.devices = [vm];
  f.state.failStop = true;
  await f.toggle(true);
  await tick(65);
  expect(f.writes).toHaveLength(1);
  expect((await f.list()).machines[0]?.idle).toBe('failed');
  await f.toggle(false);
  await tick(31);
  expect(f.writes).toHaveLength(1);
});
