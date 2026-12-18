import { expect, test, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import type { Exec } from '../src/main/exec';
import { createHardwareReader, readSources } from '../src/main/hardware/reader';
import { readRemote } from '../src/main/hardware/remote';
import { makeReading } from '../src/main/hardware/sample';

const response = (stdout: string) => ({ stdout: Buffer.from(stdout), stderr: '', code: 0, overflow: false, error: null, timedOut: false });
const mac = [
  'BOS-HW1\nDarwin\nmini\nApple M4 Pro\n2\n8000000\n1500\n88 100\n120 300',
  'Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages wired down: 10.\nAnonymous pages: 400.\nPages occupied by compressor: 100.',
  '  | "gpu-core-count" = 16\n  | "PerformanceStatistics" = {"Device Utilization %"=62}',
  ' 20 1 345 1:00.00 /Applications/Test App.app/Contents/MacOS/Test',
].join('\n::BOS::\n');

test('only explicit SSH host aliases are suggested, never usernames, wildcard rules, other values or arbitrary domains', async () => {
  const home = mkdtempSync(join(os.tmpdir(), 'test-sources-'));
  try {
    const dir = join(home, '.ssh');
    mkdirSync(dir);
    const path = join(dir, 'config');
    writeFileSync(path, 'Host mina studio-1\n  User me\n  HostName private.test\nHost * !secret *.private -x fake;name\nHOST mini # note\n  HostName mini.example.org\nHost mini\nHost=desk\n');
    expect(await readSources(home, 'https://mini.example.org/')).toEqual({ aliases: ['desk','mina','mini','studio-1'], suggested: 'mini' });
    expect((await readSources(home, 'https://mini.unrelated.org/')).suggested).toBeNull();
    expect((await readSources(home, 'https://desk.example.org/')).suggested).toBeNull();
    expect((await readSources(home, 'https://missing.example.org/')).suggested).toBeNull();
    chmodSync(path, 0o666);
    expect((await readSources(home, 'https://mini.example.org/')).aliases).toEqual([]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('one bounded noninteractive remote sample reads real counters and never trusts a path or CLI flag', async () => {
  const exec = vi.fn<Exec>(async () => response(mac));
  for (const target of ['-R80', 'db;curl', '', 'my host', 'x\n', 'a@b@c', '../../etc', 'me@-bad', 'super*']) {
    await expect(readRemote(target, exec, '/home')).rejects.toThrow();
  }
  expect(exec).not.toHaveBeenCalled();
  const sample = await readRemote('me@mini', exec, '/home');
  const [file,args,options] = exec.mock.calls[0]!;
  expect(file).toBe('/usr/bin/ssh');
  for (const arg of ['StrictHostKeyChecking=yes','BatchMode=yes','UpdateHostKeys=no','ForwardAgent=no','ClearAllForwardings=yes','--','me@mini']) expect(args).toContain(arg);
  expect(options.input).not.toMatch(/me@mini|sudo|\\binstall\\b|\\bargs=/);
  expect(options.maxBytes).toBeLessThanOrEqual(4 * 1024 * 1024);
  expect(sample).toMatchObject({ host: 'mini', model: 'Apple M4 Pro', memory: { used: 510 * 4096 },
    cores: [{idle:88,total:100},{idle:120,total:300}], graphics: { gpus: [{busy:62,cores:16}] } });
  expect(sample.processes[0]?.name).toBe('Test');
  expect(JSON.stringify(sample)).not.toContain('Applications/');
});

test('remote CPU, memory and GPU counters fail closed for truncated and invalid readings; no stale zeros', async () => {
  for (const bad of [mac.replace('\n2\n', '\n3\n'), mac.replace('8000000','-1'), mac.replace('88 100','300 100'), 'BOS-HW1\nNo Data', '']) {
    await expect(readRemote('mini', async () => response(bad), '/home')).rejects.toThrow();
  }
  const bare = await readRemote('studio', async () => response(mac.replace('88 100\n120 300','busy 25')), '/home');
  expect(makeReading(bare, undefined, new Map())).toMatchObject({ cpu: 25, cores: [null, null] });
});

test('Linux hosts expose distinct NVIDIA boards, GPU activity by PID and available memory', async () => {
  const linux = [
    'BOS-HW1\nLinux\nstudio\nExample CPU\n2\n64000000\n600\n10 100\n30 200',
    'MemAvailable: 12500 kB',
    'NVIDIA T4, 31, 1024, 16000\nNVIDIA H100, 0, 4, 80000\n# gpu pid type sm mem enc dec command\n0 91 C 32 4 0 0 python\n0 93 C 8 5 0 0 bash',
    '91 1 302 00:00:03 python\n93 1 200 00:00:01 bash',
  ].join('\n::BOS::\n');
  const data = await readRemote('studio', async () => response(linux), '/home');
  const result = makeReading(data, undefined, new Map());
  expect(result.gpus).toMatchObject([{ name: 'NVIDIA T4', busy: 31, memory: {used: 1024 ** 3} }, { busy: 0 }]);
  expect(result.memory.used).toBe(51200000);
  expect(result.workloads.map(w => w.gpu)).toEqual([80,20]);
});

test('an Intel clock speed in a CPU name is valid, but account names and control characters are rejected', async () => {
  const intel = 'Intel(R) Xeon(R) CPU E5-2680 v4 @ 2.40GHz';
  const withModel = (label: string) => readRemote('intel', async () => response(mac.replace('Apple M4 Pro', label)), '/home');
  await expect(withModel(intel)).resolves.toMatchObject({ model: intel });
  for (const bad of ['name@example.org', 'cpu\u001b', '/home/work']) await expect(withModel(bad)).rejects.toThrow();
});

test('a slow workspace lookup does not move the CPU sampling time', async () => {
  let now = 10_000;
  const exec: Exec = async file => response(file.endsWith('/ps') ? '102 1 30 1:23.31 /bin/zsh' : '');
  const source = createHardwareReader({ home: '/home', exec, now: () => now, roots: async () => {
    await new Promise(resolve => setImmediate(resolve));
    now += 2000;
    return new Map();
  } });
  expect(await source.sample(null)).toMatchObject({ ok: true, reading: { at: 10_000 } });
});

test('host reads coalesce while pending, keep baselines independent, and expose no raw errors or SSH target on failure', async () => {
  let now = 10000;
  const exec = vi.fn<Exec>(async (_file, args) => args.includes('away') ? { ...response(''), code: 255, stderr: 'private detail' } : response(mac));
  const source = createHardwareReader({ home: '/home', exec, now: () => now, roots: async () => new Map() });
  const [a,b] = await Promise.all([source.sample('mini'), source.sample('mini')]);
  expect(a).toEqual(b);
  expect(exec).toHaveBeenCalledTimes(1);
  now += 3000;
  expect(await source.sample('other')).toMatchObject({ ok: true, reading: { cpu: null } });
  const offline = await source.sample('away');
  expect(offline.ok).toBe(false);
  expect(JSON.stringify(offline)).not.toMatch(/private|away/);
});

test('an unavailable GPU does not prevent local CPU and RAM reads or attribution', async () => {
  const exec = vi.fn<Exec>(async file => file.endsWith('/ps') ? response('102 1 30 1:23.31 /bin/zsh') : { ...response(''), code: 1 });
  const source = createHardwareReader({ home: '/home', exec, roots: async () => new Map([[102,{ name:'Summer' }]]) });
  expect(await source.sample(null)).toMatchObject({ok:true, reading: { gpus: [], workloads: [{ kind: 'workspace', name:'Summer' }] }});
});
