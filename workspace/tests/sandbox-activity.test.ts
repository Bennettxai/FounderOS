import { expect, test, vi } from 'vitest';
import { getSandboxActivity } from '../src/main/machines/sandbox-activity';
import { SandboxActivitySchema } from '../src/shared/sandbox-activity';
import type { MachineRecord, MachineRun } from '../src/main/machines/types';

const uuid = (n: number) => '00000000-0000-0000-0000-' + n.toString().padStart(12, '0');
const miosa: MachineRecord = {
  id: uuid(3), scope: uuid(1) + '/' + uuid(2), name: 'Example', source: 'miosa', kind: 'sandbox',
  state: 'running', powers: ['pause'], console: true, preview: false,
};
const docker: MachineRecord = { ...miosa, source: 'docker', scope: 'unix:///tmp/docker.sock', id: 'b'.repeat(64) };
const sampled = '2026-12-01T03:04:05.000000Z';
const sample = {
  sandbox_id: miosa.id, sampled_at: sampled, sandbox_state: 'running', live: true,
  processes: [
    { pid: 555, user: 'private', command: '/private/bin/node /private/app.js --token private', cpu_percent: 134.5, rss_kb: 11 },
    { pid: 556, command: 'ghp_private --secret private', cpu_percent: 0, rss_kb: 0 },
  ],
};
const response = (data: unknown) => async () => JSON.stringify({ data });
const top = 'PID        %CPU       RSS          COMMAND\n1          0.1        20           sh\n2          15.2       1200         python3\n';

test('MIOSA projects only approved process labels, per-core CPU and RSS without inventing container totals', async () => {
  const run = vi.fn<MachineRun>(response(sample));
  const result = await getSandboxActivity(miosa, run);
  expect(run.mock.calls).toEqual([['miosa', ['top', miosa.id, '--json', '--org', uuid(1), '--retries', '0']]]);
  expect(result).toEqual({
    ok: true, live: true, sampledAt: sampled, cpuPercent: null, memoryBytes: null, memoryLimitBytes: null,
    processCount: 2, truncated: false, processes: [
      { name: 'node', cpuPercent: 134.5, memoryBytes: 11264 }, { name: 'Process', cpuPercent: 0, memoryBytes: 0 },
    ],
  });
  expect(SandboxActivitySchema.parse(result)).toEqual(result);
});

test('the last saved MIOSA snapshot stays historical and the 200-row provider ceiling is explicit', async () => {
  for (const extra of [{truncated:true},{process_count:3}]) {
    expect(await getSandboxActivity(miosa,response({...sample,...extra}))).toMatchObject({ok:true,truncated:true});
  }
  const result = await getSandboxActivity(miosa, response({
    ...sample, live: false, sandbox_state: 'paused', processes: Array(200).fill(sample.processes[0]),
  }));
  expect(result).toMatchObject({ ok: true, live: false, sampledAt: sampled, processCount: 200, truncated: true });
  for (const bad of [{ sandbox_id: uuid(9) }, { processes: null }, { processes: Array(201).fill(sample.processes[0]) }]) {
    expect(await getSandboxActivity(miosa, response({ ...sample, ...bad }))).toMatchObject({ ok: false });
  }
});

test('invalid measurements stay unknown and malicious command text cannot become a process label', async () => {
  const processes = ['private-id', 'sk-private', 'node;private', '--password', 'user@example.com', 'node\nprivate']
    .map(command => ({ command, cpu_percent: -1, rss_kb: Number.MAX_SAFE_INTEGER }));
  const result = await getSandboxActivity(miosa, response({ ...sample, processes }));
  expect(result).toMatchObject({ ok: true, processes: Array(6).fill({ name: 'Process', cpuPercent: null, memoryBytes: null }) });
});

test('Docker reads the verified Unix socket, the container summary and per-process counters with no exec', async () => {
  const run = vi.fn<MachineRun>(async (_, args) => args[2] === 'stats' ? '153.25% 3.25MiB / 2GiB\n' : top);
  const result = await getSandboxActivity(docker, run);
  expect(run.mock.calls).toEqual([
    ['docker', ['--host', docker.scope, 'stats', '--no-stream', '--format', '{{.CPUPerc}} {{.MemUsage}}', docker.id]],
    ['docker', ['--host', docker.scope, 'top', docker.id, '-eo', 'pid,pcpu,rss,comm']],
  ]);
  expect(result).toEqual({
    ok: true, live: true, sampledAt: expect.any(String), cpuPercent: 153.25,
    memoryBytes: 3407872, memoryLimitBytes: 2147483648, processCount: 2, truncated: false,
    processes: [{ name: 'python3', cpuPercent: 15.2, memoryBytes: 1228800 }, { name: 'sh', cpuPercent: 0.1, memoryBytes: 20480 }],
  });
  expect(SandboxActivitySchema.parse(result)).toEqual(result);
});

test('Docker keeps the 200 busiest rows, counts all processes and distinguishes decimal units', async () => {
  const rows = Array.from({ length: 205 }, (_, i) => `${i + 1} ${i} 32 node`);
  const result = await getSandboxActivity(docker, async (_, args) =>
    args[2] === 'stats' ? '10.0% 20MB / 1GB' : ['PID %CPU RSS COMMAND', ...rows].join('\n'));
  expect(result).toMatchObject({
    ok: true, memoryBytes: 20000000, memoryLimitBytes: 1000000000, processCount: 205, truncated: true,
  });
  if (result.ok) {
    expect(result.processes).toHaveLength(200);
    expect(result.processes[0]?.cpuPercent).toBe(204);
    expect(result.processes.at(-1)?.cpuPercent).toBe(5);
  }
});

test('a single Docker command failure preserves independent readings without deriving process count from threads', async () => {
  const run = (available: string, text: string): MachineRun => async (_, args) => {
    if (args[2] !== available) throw new Error('private daemon error');
    return text;
  };
  expect(await getSandboxActivity(docker, run('stats', '0.00% 0B / 1024KiB'))).toMatchObject({
    ok: true, cpuPercent: 0, memoryBytes: 0, memoryLimitBytes: 1048576, processCount: null, processes: [],
  });
  expect(await getSandboxActivity(docker, run('top', top))).toMatchObject({
    ok: true, cpuPercent: null, memoryBytes: null, memoryLimitBytes: null, processCount: 2,
  });
  for (const bad of ['0.00% 0B / 0B', 'private', '100.1% 123XB / 1GiB']) {
    expect(await getSandboxActivity(docker, run('stats', bad))).toMatchObject({ ok: false });
  }
});

test('stopped machines, VMs, unexpected IDs and remote Docker contexts are rejected before any command', async () => {
  const run = vi.fn<MachineRun>(response(sample));
  const bad: MachineRecord[] = [
    { ...miosa, kind: 'vm' }, { ...miosa, state: 'paused' }, { ...docker, state: 'stopped' },
    { ...miosa, scope: '--flag/' + uuid(2) }, { ...miosa, id: '-x' }, { ...docker, id: 'abc' },
    { ...docker, scope: 'ssh://other' }, { ...docker, scope: 'unix:///tmp/x\nfoo' },
  ];
  for (const input of bad) expect(await getSandboxActivity(input, run)).toMatchObject({ ok: false });
  expect(run).not.toHaveBeenCalled();
});

test('no CLI diagnostics, identifiers, command strings or unexpected fields cross IPC', async () => {
  const result = await getSandboxActivity(miosa, async () => { throw new Error('private'); });
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain('private');
  const good = await getSandboxActivity(miosa, response(sample));
  for (const bad of [{ pid: 42 }, { command: 'private' }, { name: 'node --private' }, { name: 'private-id' }, { name: 'ghp_private' }]) {
    const processes = [{ name: 'node', cpuPercent: 0, memoryBytes: null, ...bad }];
    expect(SandboxActivitySchema.safeParse({ ...good, processes }).success).toBe(false);
  }
});
