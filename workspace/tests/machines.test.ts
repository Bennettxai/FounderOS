import { describe, expect, test, vi } from 'vitest';
import { createMachines } from '../src/main/machines/service';
import type { Exec } from '../src/main/exec';
import { MachineCreateSchema, MachineInventorySchema, MachineRequestSchema } from '../src/shared/machines';

const id = (n: number) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const user = id(1);
const tenant = id(2);
const computer = {
  id: id(3), name: 'Studio', tenant_id: tenant, owner_user_id: user, state: 'active',
  kind: 'computer', template: 'miosa-desktop', ip_address: 'private', token: 'private',
};
const box = { ...computer, id: id(4), name: 'site', kind: 'sandbox', state: 'running', template: 'nextjs' };
const key = 'd'.repeat(64);

function fixture() {
  const state = {
    user, machines: [computer, box], fail: false, viewer: 'https://studio.computer.founderos.sh/viewer?token=private',
    frame: Buffer.from([255,216,255,239,255,217]),
  };
  const exec = vi.fn<Exec>(async (file, args) => {
    expect(file).toBe('/bin/miosa');
    const json = (data: unknown) => Buffer.from(JSON.stringify({ data }));
    let stdout = json({});
    if (args[0] === 'whoami') stdout = json({ id: tenant, user: { id: state.user }, key: 'private' });
    if (args[0] === 'device') stdout = json(state.machines);
    if (args[0] === 'top') stdout = json({ sandbox_id: box.id, live: true, sandbox_state: 'running',
      sampled_at: '2026-12-12T00:00:00Z', processes: [{ command: 'node --token private' }] });
    if (args[1] === 'screenshot') stdout = state.frame;
    if (args[1] === 'desktop-url') stdout = Buffer.from(state.viewer);
    if (args.includes('create') && !state.fail) {
      const name = args[args.indexOf('create') + 1]!;
      const next = { ...(args[0] === 'computer' ? computer : box), id: id(22), name };
      stdout = json({ ...next, password: 'private' });
      state.machines.push(next);
    }
    return { code: state.fail ? 1 : 0, stdout, stderr: 'private', timedOut: false, overflow: false, error: null };
  });
  const open = vi.fn(async (_url: string) => {});
  const service = createMachines({ exec, home: '/home/me', pathValue: async () => '/bin', isExecutable: path => path === '/bin/miosa', open });
  const list = async () => {
    const result = await service.list();
    if (!result.ok) throw new Error(result.error);
    return result;
  };
  const writes = () => exec.mock.calls.map(c => c[1]).filter(a => a[0] !== 'whoami' && a[0] !== 'device');
  return { state, exec, open, service, list, writes };
}

test('accepts only bounded machine references and explicit, flag-safe MIOSA creates', () => {
  const create = { account: key, kind: 'vm', name: 'design-2', size: 'small' };
  expect(MachineCreateSchema.safeParse(create).success).toBe(true);
  for (const name of ['a'.repeat(32), 'sk-demo', 'ghp_private']) {
    expect(MachineCreateSchema.safeParse({ ...create, name }).success).toBe(false);
  }
  for (const invalid of [{ name: '--flag' }, { name: 'a;id' }, { name: 'a'.repeat(70) }, { account: '' }, { size: 'freeform' }, { env: 'private' }]) {
    expect(MachineCreateSchema.safeParse({ ...create, ...invalid }).success).toBe(false);
  }
  expect(MachineRequestSchema.safeParse({ key, action: 'pause' }).success).toBe(true);
  for (const action of ['rm', 'delete', 'destroy', 'exec', 'console']) {
    expect(MachineRequestSchema.safeParse({ key, action }).success).toBe(false);
  }
  expect(MachineRequestSchema.safeParse({ key: '--help', action: 'stop' }).success).toBe(false);
});

describe('Machines on the canvas', () => {
  test('simultaneous live frames share the owner check, then recheck before reading again', async () => {
    const f = fixture();
    const { machines } = await f.list();
    const vm = machines.find(m => m.kind === 'vm')!.key;
    const sandbox = machines.find(m => m.kind === 'sandbox')!.key;
    f.exec.mockClear();
    const [frame, activity] = await Promise.all([f.service.preview(vm), f.service.activity(sandbox)]);
    expect(frame.ok).toBe(true);
    expect(activity).toMatchObject({ ok: true, live: true, processes: [{ name: 'node' }] });
    expect(JSON.stringify(activity)).not.toContain('private');
    expect(f.exec.mock.calls.filter(([, args]) => args[0] === 'device')).toHaveLength(1);
    expect((await f.service.activity(vm)).ok).toBe(false);
    f.state.machines = [{ ...box, state: 'paused' }];
    expect((await f.service.activity(sandbox)).ok).toBe(false);
    f.state.machines = [box];
    f.state.user = id(99);
    expect((await f.service.activity(sandbox)).ok).toBe(false);
    expect(f.writes().filter(a => a[0] === 'top')).toHaveLength(1);
  });

  test('a late failed read cannot orphan the machines from a newer good list', async () => {
    const f = fixture();
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    f.exec.mockImplementationOnce(async () => { await paused; throw new Error('offline'); });
    const slow = f.list();
    const ready = await f.list();
    release();
    await slow;
    const sandbox = ready.machines.find(m => m.kind === 'sandbox')!;
    expect(await f.service.console(sandbox.key)).not.toBeNull();
  });

  test('inventory exposes only the signed-in user’s machines, excluding backing stores and secrets', async () => {
    const f = fixture();
    f.state.machines.push(
      { ...computer, id: id(5), owner_user_id: id(99) },
      { ...box, id: id(6), tenant_id: id(99) },
      { ...box, id: id(7), template: 'miosa-computer' },
      { ...computer, id: id(8), name: 'ManyChat' },
      { ...computer, id: '--bad' },
    );
    const result = await f.list();
    expect(MachineInventorySchema.parse(result)).toEqual(result);
    expect(result.machines).toHaveLength(2);
    expect(result.machines).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'vm', state: 'running', name: 'Studio', preview: true, powers: ['stop'] }),
      expect.objectContaining({ kind: 'sandbox', state: 'running', console: true, powers: ['pause', 'stop'] }),
    ]));
    expect(result.account).toMatch(/^[a-f0-9]{64}$/);
    for (const raw of [user,tenant,box.id,computer.id,'private']) expect(JSON.stringify(result)).not.toContain(raw);
    expect(f.writes()).toEqual([]);
    f.state.user = '';
    expect((await f.list()).machines).toEqual([]);
  });

  test('power commands recheck the exact owner, state and scope, and cannot be forged or repeated', async () => {
    const f = fixture();
    const vm = (await f.list()).machines.find(m => m.kind === 'vm')!.key;
    expect((await f.service.act({ key, action: 'start' })).ok).toBe(false);
    expect((await f.service.act({ key: vm, action: 'start' })).ok).toBe(false);
    f.state.machines[0] = { ...computer, owner_user_id: id(99) };
    expect((await f.service.act({ key: vm, action: 'stop' })).ok).toBe(false);
    expect(f.writes()).toHaveLength(0);
    f.state.machines[0] = computer;
    await f.list();
    const duplicate = await Promise.all([0,1].map(() => f.service.act({ key: vm, action: 'stop' })));
    expect(duplicate.filter(r => r.ok)).toHaveLength(1);
    expect(f.writes()).toHaveLength(1);
    expect(f.writes()[0]).toEqual(expect.arrayContaining(['computer','stop',computer.id,'--yes','--org',tenant,'--retries','0']));
    f.state.machines[0] = { ...computer, state: 'stopped' };
    expect((await f.service.act({ key: vm, action: 'start' })).ok).toBe(true);
    expect(f.writes().at(-1)?.slice(0,3)).toEqual(['computer','start',computer.id]);
  });

  test('MIOSA can stop a running or paused sandbox without resuming it, and never stops one that is already off', async () => {
    const f = fixture();
    const sandbox = (await f.list()).machines.find(m => m.kind === 'sandbox')!.key;
    for (const state of ['running','paused']) {
      f.state.machines[1] = { ...box, state };
      expect((await f.list()).machines.find(m => m.key === sandbox)?.powers).toContain('stop');
      expect(await f.service.act({ key:sandbox, action:'stop' })).toEqual({ok:true});
    }
    for (const state of ['stopped','pausing','error','unknown']) {
      f.state.machines[1] = { ...box, state };
      expect((await f.service.act({ key:sandbox, action:'stop' })).ok).toBe(false);
    }
    expect(f.writes()).toEqual(Array(2).fill(['stop',box.id,'--json','--org',tenant,'--retries','0']));
  });

  test('a sandbox has a fixed interactive console and pauses or resumes without deleting anything', async () => {
    const f = fixture();
    const sandbox = (await f.list()).machines.find(m => m.kind === 'sandbox')!.key;
    const cmd = await f.service.console(sandbox);
    expect(cmd?.file).toBe('/bin/miosa');
    expect(cmd?.args.slice(0,2)).toEqual(['console', box.id]);
    expect((await f.service.act({ key: sandbox, action: 'pause' })).ok).toBe(true);
    f.state.machines[1] = { ...box, state: 'paused' };
    expect(await f.service.console(sandbox)).toBeNull();
    expect((await f.service.act({ key: sandbox, action: 'resume' })).ok).toBe(true);
    expect(f.writes().map(a => a.slice(0,2))).toEqual([['pause', box.id], ['resume', box.id]]);
    f.state.fail = true;
    expect((await f.list()).offline).toContain('miosa');
    expect(JSON.stringify(await f.service.act({ key: sandbox, action: 'resume' }))).not.toContain('private');
  });

  test('desktop images and viewer links require a running owned VM, and the link stays in main', async () => {
    const f = fixture();
    const result = await f.list();
    const vm = result.machines.find(m => m.kind === 'vm')!.key;
    const other = result.machines.find(m => m.kind === 'sandbox')!.key;
    expect((await f.service.preview(other)).ok).toBe(false);
    expect((await f.service.preview(vm))).toEqual({ ok: true, image: 'data:image/jpeg;base64,' + f.state.frame.toString('base64') });
    expect(await f.service.act({ key: vm, action: 'open' })).toEqual({ ok: true });
    expect(f.open).toHaveBeenCalledWith(f.state.viewer);
    f.state.viewer = 'https://studio.computer.founderos.sh.evil.example/viewer';
    expect((await f.service.act({ key: vm, action: 'open' })).ok).toBe(false);
    expect(f.open).toHaveBeenCalledTimes(1);
    f.state.frame = Buffer.from('<html>private</html>');
    expect((await f.service.preview(vm)).ok).toBe(false);
    f.state.user = id(99);
    expect((await f.service.preview(vm)).ok).toBe(false);
  });

  test.each(['vm','sandbox'] as const)('creates a %s once without importing local secrets, and only pins a verified new instance', async kind => {
    const f = fixture();
    const { account } = await f.list();
    const req = { account: account!, name: 'design-2', kind, size: 'small' as const };
    expect((await f.service.create({ ...req, account: key })).ok).toBe(false);
    expect((await f.service.create({ ...req, name: 'site' })).ok).toBe(false);
    expect(f.writes()).toHaveLength(0);
    const out = await f.service.create(req);
    const newMachine = (await f.list()).machines.find(m => m.name === req.name);
    expect(newMachine?.kind).toBe(kind);
    expect(out).toEqual({ ok: true, key: newMachine!.key });
    expect(f.writes()).toHaveLength(1);
    const args = f.writes()[0]!;
    expect(args.slice(0,kind === 'vm' ? 3 : 2)).toEqual([...(kind === 'vm' ? ['computer'] : []),'create',req.name]);
    expect(args).toEqual(expect.arrayContaining(['--no-env','--size','small','--org',tenant,'--retries','0']));
  });
});
