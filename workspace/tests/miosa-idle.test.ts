import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { checkIdle } from '../src/main/machines/miosa-idle';
import type { MachineRecord, MachineRun } from '../src/main/machines/types';

const id = (n: number) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const vm: MachineRecord = {
  id: id(3),
  name: 'Design',
  scope: id(1) + '/' + id(2),
  source: 'miosa',
  kind: 'vm',
  state: 'running',
  preview: true,
  console: false,
  powers: ['stop'],
};
const box: MachineRecord = { ...vm, id: id(4), kind: 'sandbox', preview: false, console: true };

function fixture() {
  const computer = {
    id: vm.id,
    tenant_id: id(1),
    owner_user_id: id(2),
    status: 'active',
    ready: true,
    always_on: false,
    persist_disk: 'full',
    agent_status: 'ready',
    agent_session_id: null,
    setup_status: null,
  };
  const metrics = {
    computer_id: vm.id,
    resources: { available: true, step_seconds: 60 },
    current: { cpu_percent: 0.03, uptime_sec: 3600 },
    series: {
      cpu_percent: [
        { t: ago(100), v: 0.06 },
        { t: ago(40), v: 0.04 },
      ],
    },
  };
  const sandbox = {
    id: box.id,
    tenant_id: id(1),
    owner_id: id(2),
    persistent: true,
    state: 'running',
    ready: true,
    started_at: ago(3600),
    always_on: false,
    host_reachable: true,
    services: null,
    last_activity_at: ago(1900),
    checkpoint_pending: false,
    deletion_pending: false,
    agent_session_id: null,
  };
  const top = {
    sandbox_id: box.id,
    live: true,
    sampled_at: ago(3),
    sandbox_state: 'running',
    processes: [{ command: 'systemd', cpu_percent: 0 }],
  };
  const state = { computer, metrics, sandbox, top, desktop: 'idle\n', jobs: [] as unknown[], pending: '' };
  const run = vi.fn<MachineRun>(async (_, args) => {
    const json = (data: unknown) => JSON.stringify({ data });
    if (args[0] === 'run') return json(args.includes('--status') ? (args.includes(state.pending) ? [{}] : []) : state.jobs);
    if (args[0] === 'top') return json(top);
    if (args[0] === 'api') return JSON.stringify(args[2]!.startsWith('/sandboxes/') ? sandbox : metrics);
    if (args[1] === 'get') return json(computer);
    if (args[1] === 'exec') return state.desktop;
    throw Error('no other operations allowed');
  });
  return { ...state, state, run };
}

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-15T14:00:00Z') }));
afterEach(() => vi.useRealTimers());

test('only verified machines can be idle and all probes stay scoped, read only and non-waking', async () => {
  const f = fixture();
  for (const machine of [vm, box]) {
    expect(await checkIdle(machine, f.run)).toBe('idle');
  }
  expect(await checkIdle(vm, f.run, true)).toBe('idle');
  expect(await checkIdle(box, f.run, true)).toBe('idle');
  for (const [file, args] of f.run.mock.calls) {
    expect(file).toBe('miosa');
    expect(args.slice(args.indexOf('--org'), args.indexOf('--org') + 4)).toEqual(['--org', id(1), '--retries', '0']);
    if (args[0] === 'api') expect(args).not.toContain('--json');
    if (args[1] === 'exec') expect(args).toContain('--auto-wake=false');
  }
  expect(f.run.mock.calls.filter(([, args]) => args.includes('exec'))).toHaveLength(2);
  f.run.mockClear();
  for (const machine of [
    { ...vm, source: 'lima' as const },
    { ...vm, state: 'stopped' as const },
    { ...vm, name: 'ManyChat' },
  ]) {
    expect(await checkIdle(machine, f.run)).not.toBe('idle');
  }
  expect(f.run).not.toHaveBeenCalled();
});

test('unknown or stale machine evidence always vetoes a stop', async () => {
  for (const changes of [
    { ready: false },
    { always_on: true },
    { agent_session_id: 'live' },
    { agent_session_id: undefined },
    { status: 'starting' },
    { id: box.id },
    { owner_user_id: id(6) },
    { tenant_id: id(7) },
    { agent_status: 'busy' },
    { persist_disk: 'ephemeral' },
    { setup_status: 'pending' },
  ]) {
    const f = fixture();
    Object.assign(f.computer, changes);
    expect(await checkIdle(vm, f.run, true)).not.toBe('idle');
    expect(f.run.mock.calls.some(([, args]) => args.includes('exec'))).toBe(false);
  }
  for (const changes of [
    { computer_id: box.id },
    { resources: { available: false } },
    { current: { cpu_percent: 10, uptime_sec: 3600 } },
    { current: { cpu_percent: 0, uptime_sec: 100 } },
    { series: { cpu_percent: [{ t: ago(33), v: 4 }] } },
    { series: { cpu_percent: [{ t: ago(220), v: 0 }] } },
    { series: { cpu_percent: [] } },
  ]) {
    const f = fixture();
    Object.assign(f.metrics, changes);
    expect(await checkIdle(vm, f.run, true)).not.toBe('idle');
  }
  for (const reply of ['busy', '', 'unsupported', 'idle\nextra']) {
    const f = fixture();
    f.state.desktop = reply;
    expect(await checkIdle(vm, f.run, true)).not.toBe('idle');
  }
  expect(
    await checkIdle(vm, async () => {
      throw Error('offline');
    }),
  ).toBe('unknown');
});

test('sandbox host, task or process uncertainty blocks automatic power even at zero CPU', async () => {
  for (const changes of [
    { owner_id: id(8) },
    { tenant_id: id(8) },
    { id: vm.id },
    { state: 'paused' },
    { ready: false },
    { persistent: false },
    { deletion_pending: true },
    { checkpoint_pending: true },
    { always_on: true },
    { agent_session_id: 'live' },
    { host_reachable: false },
    { services: [{}] },
    { services: undefined },
    { deletion_pending: undefined },
    { checkpoint_pending: undefined },
    { agent_session_id: false },
    { started_at: ago(300) },
    { last_activity_at: ago(1799) },
    { last_activity_at: null },
  ]) {
    const f = fixture();
    Object.assign(f.sandbox, changes);
    expect(await checkIdle(box, f.run, true)).not.toBe('idle');
  }
  for (const changes of [
    { live: false },
    { sampled_at: ago(120) },
    { sampled_at: null },
    { sandbox_id: vm.id },
    { processes: [] },
    { truncated: true },
    { process_count: 4 },
    { processes: [{ command: 'python3', cpu_percent: 0 }] },
    { processes: [{ command: 'private_task', cpu_percent: 0 }] },
    { processes: [{ command: 'sshd', cpu_percent: 4 }] },
    { processes: Array(200).fill({ command: 'systemd', cpu_percent: 0 }) },
  ]) {
    const f = fixture();
    Object.assign(f.top, changes);
    expect(await checkIdle(box, f.run, true)).not.toBe('idle');
  }
});

test('pending runs, recent work and a failure to list jobs all reset idle evidence', async () => {
  for (const machine of [vm, box]) {
    const f = fixture();
    for (const pending of ['running', 'queued']) {
      f.state.pending = pending;
      expect(await checkIdle(machine, f.run)).toBe('busy');
      expect(await checkIdle(machine, f.run, true)).toBe('busy');
    }
    f.state.pending = '';
    for (const job of [
      { status: 'running' },
      { status: 'queued' },
      { status: 'succeeded', finished_at: ago(30) },
      { status: 'invalid' },
    ]) {
      f.state.jobs = [job];
      expect(await checkIdle(machine, f.run)).not.toBe('idle');
    }
    f.state.jobs = [{ status: 'succeeded', finished_at: ago(2200) }];
    expect(await checkIdle(machine, f.run, true)).toBe('idle');
    const unknown: MachineRun = (file, args) => (args[0] === 'run' ? Promise.resolve('{}') : f.run(file, args));
    expect(await checkIdle(machine, unknown, true)).not.toBe('idle');
  }
});
