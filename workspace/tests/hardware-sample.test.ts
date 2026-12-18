import { expect, test } from 'vitest';
import { makeReading, parseGraphics, parseMemory, parseProcesses, type Sample } from '../src/main/hardware/sample';

const gpu = (a: number, b: number) => [
  '  +-o Apple GPU  <class AGXAccelerator, id 0x1>',
  '  |   "gpu-core-count" = 20',
  '  |   "PerformanceStatistics" = {"Device Utilization %"=42,"Tiler Utilization %"=9,"Renderer Utilization %"=39}',
  '  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x110>',
  '  |   "AppUsage" = ({"API"="Metal","accumulatedGPUTime"=100},{"API"="Metal","accumulatedGPUTime"=' + a + '})',
  '  |   "IOUserClientCreator" = "pid 103, render"',
  '  +-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x111>',
  '  |   "IOUserClientCreator" = "pid 202, app"',
  '  |   "AppUsage" = ({"accumulatedGPUTime"=' + b + '})',
].join('\n');

const raw = (t: number) => [
  '101 1 10 0:00.00 /bin/zsh',
  '102 101 30 0:00.00 /usr/local/node',
  '103 102 20 0:0' + t + '.00 /Users/secret/build/render',
  '201 1 40 1:00.32 /Applications/Some Editor.app/Contents/MacOS/Some Editor',
  '202 201 70 1092:11.22 /Applications/Some Editor.app/Contents/Frameworks/Editor Helper.app/Contents/MacOS/Helper',
  '9 0 1 00:10.02 /System/Library/some-service',
].join('\n');

function snap(t: number): Sample {
  return {
    at: 5000 + t * 1000, host: 'Mac', model: 'M5', uptime: 555 + t,
    cores: [{ total: 1000 + 100 * t, idle: 100 + 10 * t }, { total: 400 + 100 * t, idle: 12 + 70 * t }],
    memory: { total: 3276800, used: 900000, wired: 17000, compressed: 50000 },
    processes: parseProcesses(raw(t)), graphics: parseGraphics(gpu(12000 + t * 300, 900 + t * 100)),
  };
}
const roots = new Map([[101, { name: 'Design', project: 'Studio' }]]);

test('credentials and private labels are withheld from every renderer-facing counter', () => {
  const secret = 'ghp_' + 'test'.repeat(10);
  const sample = snap(0);
  sample.host = secret;
  sample.graphics.gpus[0]!.name = 'Card ' + secret;
  sample.processes.push(...parseProcesses('900 1 31 0:00.00 /Applications/' + secret + '.app/Contents/MacOS/' + secret));
  const result = makeReading(sample, undefined, new Map([[101, { project: secret, name: 'Task ' + secret }]]));
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(result.model).toBe('M5');
});

test('rounded or inconsistent process times cannot report a workload above full machine capacity', () => {
  const before = snap(0), now = snap(4);
  for (const sample of [before, now]) {
    sample.cores = sample.cores.slice(0, 1);
    const seconds = sample === before ? '00' : '03';
    sample.processes = parseProcesses([101, 102].map(pid => pid + ' 1 100 00:00:' + seconds + ' python').join('\n'));
  }
  expect(makeReading(now, before, roots).workloads[0]?.cpu).toBe(75);
  expect(makeReading(now, before, new Map()).workloads[0]?.cpu).toBeNull();
});

test('time deltas drive each core, process capacity, Metal share and grouped app footprints', () => {
  const result = makeReading(snap(2), snap(0), roots);
  expect(result.cores).toEqual([90, 30]);
  expect(result.cpu).toBe(60);
  expect(result.gpus).toEqual([{ name: 'Apple GPU', cores: 20, busy: 42, tiler: 9, renderer: 39 }]);
  const work = result.workloads.find(w => w.kind === 'workspace');
  expect(work).toMatchObject({ name: 'Design', project: 'Studio', cpu: 50, gpu: 75, memory: 60 * 1024 });
  expect(work?.processes.map(p => p.pid).sort()).toEqual([101,102,103]);
  const app = result.workloads.find(w => w.name === 'Some Editor');
  expect(app).toMatchObject({ kind: 'app', cpu: 0, gpu: 25, memory: 110 * 1024 });
  expect(app?.processes).toHaveLength(2);
  expect(result.workloads.flatMap(w => w.processes)).toHaveLength(6);
  expect(JSON.stringify(result)).not.toMatch(/secret|Applications|accumulatedGPUTime/);
});

test('first and paused samples, missing counters and replaced PIDs are unknown, never synthetic utilization', () => {
  for (const before of [undefined, { ...snap(1), at: -1e7 }, snap(2)]) {
    const r = makeReading(snap(2), before, roots);
    expect(r.cpu).toBeNull();
    expect(r.workloads.every(w => w.cpu === null && w.gpu === null)).toBe(true);
  }
  const next = snap(4);
  next.graphics = parseGraphics('');
  next.processes = parseProcesses(raw(4).replace('build/render', 'build/new-job') + '\n88 88 10 1:01.34 self');
  const result = makeReading(next, snap(3), roots);
  expect(result.gpus).toEqual([]);
  expect(result.workloads.every(w => w.gpu === null)).toBe(true);
  expect(result.workloads.flatMap(w => w.processes).find(p => p.pid === 103)?.cpu).toBeNull();
  expect(result.workloads.flatMap(w => w.processes).filter(p => p.pid === 88)).toHaveLength(1);
});

test('memory uses vm_stat page sizes, resident process bytes and reclaimable memory correctly', () => {
  const mem = parseMemory('Mach Virtual Memory Statistics: (page size of 16384 bytes)\n' +
    'Pages wired down:    3.\nAnonymous pages:  10.\nPages occupied by compressor: 4.\nFile-backed pages: 48.', 1000000, 1);
  expect(mem).toEqual({ total: 1000000, used: 17 * 16384, wired: 3 * 16384, compressed: 4 * 16384 });
  expect(parseMemory('', 4000, 900)).toMatchObject({ used: 3100, compressed: null });
  expect(parseMemory('MemAvailable:     80 kB', 100000, 0).used).toBe(18080);
});

test('one GPU client cannot claim an adjacent process; invalid counters stay unknown', () => {
  const next = parseGraphics(gpu(20, 1).replace('"IOUserClientCreator" = "pid 103, render"', '').replace('42', '142'));
  expect(next.gpus[0]?.busy).toBeNull();
  expect([...next.times.keys()]).toEqual([202]);
  expect(parseProcesses('1 0 12 01:02:05 /bin/test\nnot data\n0 0 0 10:00.00 zero\n2 1 20 1-01:02:05 compute')).toMatchObject([
    { pid: 1, name: 'test', time: 3725000 }, { pid: 2, name: 'compute', time: 90125000 },
  ]);
});
