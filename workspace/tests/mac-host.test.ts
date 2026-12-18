import { expect, test, vi } from 'vitest';
import { createMachines } from '../src/main/machines/service';
import { DEFAULT_FOUNDEROS_URL } from '../src/shared/urls';
import type { Exec } from '../src/main/exec';
import { MachineInventorySchema } from '../src/shared/machines';
import { MacHostResultSchema, type MacSave } from '../src/shared/mac-vms';

const G = 2 ** 30;
const miniAddress = new URL(DEFAULT_FOUNDEROS_URL).hostname;
const miniAlias = miniAddress.split('.')[0]!;
const token = '12345678-1111-4444-8888-123456789ABC';
const create = { action: 'create', host: 'local', name: 'builder', cpus: 4, ramGiB: 8 } as const;
function row(name = 'builder', status = 'Stopped', ramGiB = 8, cpus = 4) {
  return { name, status, cpus, memory: ramGiB * G, arch: 'aarch64', vmType: 'vz', dir: '/secret',
    config: { os: 'Darwin', plain: true, video: {display: 'default'}, mounts: [] as string[], ssh: {forwardAgent:false, loadDotSSHPubKeys:false} } };
}
function fixture() {
  const state = {
    installed: true, alias: miniAlias as string|null, gui: true, free: 80, hv: 1, auth: true, images: true,
    bad: false, rows: [] as ReturnType<typeof row>[], commit: true, stamp: token, attempted: [] as string[],
  };
  const exec = vi.fn<Exec>(async (file, args, options) => {
    const remote = file === '/usr/bin/ssh';
    const command = args.join(' ') + ' ' + (options.input ?? '');
    const header = ['BOS-MAC-1', (remote ? 24 : 48)*G, remote ? 12 : 18, state.hv, 1, remote ? '26.3.1' : '26.6.2',
      state.free * 1024 ** 2, +state.gui, +state.installed];
    let data = '';
    if (command.includes('BOS-MAC-1')) {
      data = [...header, ...(state.installed && state.images ? ['image 26.5','image 15.6.1'] : []),
        ...state.rows.flatMap(r => [...(state.stamp ? ['ready '+r.name+' '+state.stamp] : []), JSON.stringify(r)])].join('\n');
    } else {
      state.attempted.push(command);
      if (state.commit) {
        if (command.includes('brew install lima')) state.installed = true;
        if (command.includes('limactl create')) state.rows.push(row());
        if (command.includes('limactl edit')) state.rows[0] = row('builder','Stopped',10,5);
        if (command.includes('limactl start')) state.rows[0]!.status = 'Running';
        if (command.includes('limactl stop')) state.rows[0]!.status = 'Stopped';
      }
    }
    return { stdout: Buffer.from(data), stderr: 'secret', code: state.auth && !state.bad ? 0 : 1, timedOut: false, overflow: false, error: null };
  });
  const m = createMachines({ exec, home: '/fake', isExecutable: () => false, pathValue: async () => null,
    miniHost: async () => state.alias, open: async () => {} });
  return { state, exec, m };
}

test('reads real host limits without offering arbitrary SSH or exposing guest directories and requires a compatible Apple image', async () => {
  const { state, m, exec } = fixture();
  expect(await m.list()).toMatchObject({ ok:true, machines:[] });
  expect(exec).not.toHaveBeenCalled();
  expect(await m.macHost('local')).toMatchObject({ok:true,ramGiB:48,cpus:18,freeDiskGiB:80,version:'26.5'});
  state.rows = [row('other','Running')];
  const mini = await m.macHost('mini');
  expect(MacHostResultSchema.parse(mini)).toMatchObject({ok:true,ramGiB:24,cpus:12,usedGiB:8,usedCpus:4,version:'15.6.1'});
  expect(JSON.stringify(mini)).not.toMatch(/secret|test-mini|12345678/);
  const [file,args] = exec.mock.calls.at(-1)!;
  expect(file).toBe('/usr/bin/ssh');
  expect(args).toEqual(expect.arrayContaining(['BatchMode=yes','ForwardAgent=no','StrictHostKeyChecking=yes',miniAlias,'HostName='+miniAddress]));
  for (const alias of [null, 'bad;id','-oProxyCommand=x','alternate-web-server']) {
    state.alias = alias;
    expect(await m.macHost('mini')).toMatchObject({ok:false});
  }
  expect(exec).toHaveBeenCalledTimes(2);
  state.hv = 0;
  expect(await m.macHost('local')).toMatchObject({ok:false});
});

test('new desktop installs only the compatible Apple guest, shares no home, verifies the allocation and appears on canvas', async () => {
  const { state, m, exec } = fixture();
  const result = await m.macSave({ ...create, host:'mini' });
  if (!result.ok) throw Error(result.error);
  const cmd = state.attempted[0]!;
  for (const value of ['limactl create','--name=builder','--memory=8','--cpus=4','--disk=64','--mount-none','--plain','--video','template:macos-15','.bos-macs'])
    expect(cmd).toContain(value);
  expect(cmd).not.toMatch(/--force|template:ubuntu/);
  expect(cmd).toContain('LIMA_TEMPLATES_PATH=/opt/homebrew/share/lima/templates');
  expect(cmd).toContain('override.yaml');
  expect(cmd).toContain('default.yaml');
  const probe = exec.mock.calls[0]![2].input!;
  expect(probe).toContain('https://updates.cdn-apple.com/');
  expect(probe).toContain('sha256:');
  expect(probe).toContain('lima-guestagent.Darwin-aarch64');
  expect(probe).toContain('templates/macos-$major.yaml');
  expect(exec.mock.calls[1]![2].timeoutMs).toBeGreaterThan(900_000);
  const inventory = MachineInventorySchema.parse(await m.list());
  expect(inventory).toMatchObject({ok:true,machines:[{key:result.key,source:'mini',kind:'vm',powers:['start']}]});
  expect(JSON.stringify(inventory)).not.toMatch(/secret|test-mini|12345678/);
  expect(await m.act({ key: result.key, action:'start' })).toEqual({ok:true});
  expect(state.attempted[1]).toContain('limactl start');
  const shell = await m.console(result.key);
  expect(shell?.file).toBe('/usr/bin/ssh');
  expect(shell?.args).toContain('-tt');
  expect(shell?.args).toContain('HostName='+miniAddress);
  expect(shell?.args.join(' ')).toContain('limactl shell --workdir=/ builder');
  expect(await m.act({key:result.key,action:'stop'})).toEqual({ok:true});
  expect(state.attempted[2]).toContain('limactl stop');
  expect(state.attempted[2]).not.toContain('--force');
  expect(await m.console(result.key)).toBeNull();
  state.stamp = token.replace('1234','3456');
  expect(await m.act({ key:result.key,action:'start' })).toMatchObject({ok:false});
  expect(state.attempted).toHaveLength(3);
});

test('local resize edits only a stopped, identified VM and checks its actual allocation', async () => {
  const { state, m } = fixture();
  state.rows = [row()];
  const result = await m.macHost('local');
  if (!result.ok) throw Error(result.error);
  const {key} = result.vms[0]!;
  const req = {action:'resize',host:'local',key,cpus:5,ramGiB:10} as const;
  expect(await m.macSave(req)).toEqual({ok:true,key});
  expect(state.attempted[0]).toMatch(/limactl edit .*--cpus=5 .*--memory=10 .*builder/);
  state.rows[0]!.status = 'Running';
  expect(await m.macSave(req)).toMatchObject({ok:false});
  state.rows[0]!.status = 'Stopped';
  expect(await m.macSave({...req,host:'mini'})).toMatchObject({ok:false});
  expect(state.attempted).toHaveLength(1);
  state.commit = false;
  expect(await m.macSave({...req,cpus:4})).toMatchObject({ok:false});
});

test('refuses invalid, stale, busy or over-budget requests with no VM command', async () => {
  const { state, m } = fixture();
  for (const bad of [{ramGiB:41},{cpus:17},{host:'remote'},{name:'--help'},{name:'$(id)'},{image:'untrusted'}])
    expect((await m.macSave({...create,...bad} as MacSave)).ok).toBe(false);
  state.free = 20;
  expect(await m.macSave(create)).toMatchObject({ok:false, error: expect.stringMatching(/50 GiB of free disk space.*20 GiB.*30 GiB/)});
  state.free = 60;
  state.gui = false;
  expect(await m.macSave(create)).toMatchObject({ok:false});
  state.gui = true;
  state.rows = [row('other','Running',12)];
  expect(await m.macSave({...create,host:'mini'})).toMatchObject({ok:false});
  state.rows = [row('builder')];
  expect(await m.macSave(create)).toMatchObject({ok:false});
  expect(state.attempted).toEqual([]);
  state.rows = [];
  const results = await Promise.all([m.macSave(create),m.macSave({...create,name:'another'})]);
  expect(results.filter(r=>r.ok)).toHaveLength(1);
  expect(state.attempted).toHaveLength(1);
});

test('startup rechecks RAM and refuses unfinished installs, unsafe config or lost ownership', async () => {
  const { state, m } = fixture();
  state.rows = [row()];
  const result = await m.macHost('mini');
  if (!result.ok) throw Error(result.error);
  const {key} = result.vms[0]!;
  await m.list();
  const start = () => m.act({key,action:'start'});
  state.rows.push(row('second','Running',12,4));
  expect((await start()).ok).toBe(false);
  state.rows.pop();
  state.stamp = '';
  expect((await start()).ok).toBe(false);
  state.stamp = token;
  for (const unsafe of [{os:'Linux'},{mounts:['/Users']},{plain:false},{ssh:{forwardAgent:true}}]) {
    const r = row();
    Object.assign(r.config,unsafe);
    state.rows = [r];
    expect((await start()).ok).toBe(false);
  }
  state.bad = true;
  expect(JSON.stringify(await m.macHost('mini'))).not.toContain('secret');
  expect(state.attempted).toHaveLength(0);
});

test('Lima install is explicit, checked afterwards and never creates a guest on its own', async () => {
  const {state,m} = fixture();
  state.installed = false;
  expect(await m.macHost('mini')).toMatchObject({ok:true,installed:false});
  expect((await m.macSave({...create,host:'mini'})).ok).toBe(false);
  expect(state.attempted).toHaveLength(0);
  state.commit = false;
  expect((await m.macInstall('mini')).ok).toBe(false);
  state.commit = true;
  expect(await m.macInstall('mini')).toEqual({ok:true});
  expect(state.attempted.every(c=>c.includes('brew install lima') && !c.includes('sudo'))).toBe(true);
});

test('an incomplete restore stays visible, keeps its files and cannot be reused or started', async () => {
  const {state,m} = fixture();
  state.stamp = '';
  state.rows = [row()];
  expect(await m.macHost('local')).toMatchObject({ok:true,incomplete:['builder'],vms:[]});
  expect(await m.macSave(create)).toMatchObject({ok:false,error:expect.stringMatching(/incomplete/i)});
  expect(state.attempted).toEqual([]);
});

test('missing restore images disable creation without locking users out of existing guests',async () => {
  const {state,m} = fixture();
  state.images = false;
  state.rows = [row('worker','Running')];
  const result = await m.macHost('local');
  if (!result.ok) throw Error(result.error);
  expect(result.version).toBeNull();
  expect(await m.macSave(create)).toMatchObject({ok:false,error:expect.stringMatching(/image/i)});
  expect(state.attempted).toHaveLength(0);
  await m.list();
  const key = result.vms[0]!.key;
  expect(await m.console(key)).toMatchObject({file:'/bin/sh'});
  expect(await m.act({key, action:'stop'})).toEqual({ok:true});
});
test('only the outer SSH process uses this Mac’s login agent, without forwarding it', async () => {
  vi.stubEnv('SSH_AUTH_SOCK','/tmp/test-agent.sock');
  try {
    const {m,exec} = fixture();
    await m.macHost('local');
    await m.macHost('mini');
    expect(exec.mock.calls[0]![2].env).not.toHaveProperty('SSH_AUTH_SOCK');
    expect(exec.mock.calls[1]![2].env.SSH_AUTH_SOCK).toBe('/tmp/test-agent.sock');
    expect(exec.mock.calls[1]![1]).toContain('ForwardAgent=no');
    expect(exec.mock.calls[1]![2].input).not.toContain('test-agent.sock');
  } finally { vi.unstubAllEnvs(); }
});
