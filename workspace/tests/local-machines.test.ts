import { expect, test, vi } from 'vitest';
import { localCommand, scanLocal } from '../src/main/machines/local';
import type { MachineRun } from '../src/main/machines/types';

const socket = 'unix:///Users/dev/.docker/run/docker.sock';
const id = 'ab'.repeat(32);
const rows = (...records: object[]) => records.map(x => JSON.stringify(x)).join('\n') + '\n';

test('Docker inventory and controls stay on the local socket even if the default context changes', async () => {
  const run = vi.fn<MachineRun>()
    .mockResolvedValueOnce(socket + '\n')
    .mockResolvedValueOnce(rows({ id, name: 'billing-db', status: 'running', env: 'private' }));
  const machines = await scanLocal('docker', run);
  expect(run.mock.calls[0]).toEqual(['docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']]);
  const [file, args] = run.mock.calls[1]!;
  expect(file).toBe('docker');
  expect(args.slice(0, 6)).toEqual(['--host', socket, 'ps', '--all', '--no-trunc', '--format']);
  expect(args[6]).not.toMatch(/Labels|Command|Mounts|Ports/);
  expect(machines).toEqual([{
    source: 'docker', kind: 'sandbox', scope: socket, id, name: 'billing-db', state: 'running',
    powers: ['pause'], console: true, preview: false,
  }]);
  const machine = machines[0]!;
  expect(localCommand(machine, 'console')).toEqual({ file: 'docker', args: ['--host', socket, 'exec', '-it', id, 'sh'] });
  expect(localCommand(machine, 'pause').args).toEqual(['--host', socket, 'pause', id]);
  expect(() => localCommand(machine, 'stop')).toThrow();
  expect(() => localCommand(machine, 'start')).toThrow();
  expect(() => localCommand({ ...machine, scope: 'ssh://unrelated' }, 'pause')).toThrow();
  expect(() => localCommand({ ...machine, id: '--all' }, 'pause')).toThrow();
});

test('remote or malformed Docker endpoints are rejected before any attempt to list containers', async () => {
  for (const value of ['ssh://work', 'tcp://127.0.0.1', 'unix://remote/path', 'unix:///a\nunix:///b', '']) {
    const run = vi.fn<MachineRun>().mockResolvedValue(value);
    await expect(scanLocal('docker', run)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  }
});

test('only full container IDs are addressable, and resume maps to Docker unpause', async () => {
  const machines = await scanLocal('docker', async (_, args) => args[0] === 'context' ? socket : rows(
    { id: id.slice(0, 12), name: 'short', status: 'running' },
    { id, name: 'demo', status: 'paused' },
    { id: 'c'.repeat(64), name: 'api', status: 'exited' },
    { id: 'd'.repeat(64), name: 'test', status: 'restarting' },
  ));
  expect(machines.map(m => [m.state, m.powers, m.console])).toEqual([
    ['paused', ['resume'], false], ['stopped', ['start'], false], ['starting', [], false],
  ]);
  expect(localCommand(machines[0]!, 'resume').args).toEqual(['--host', socket, 'unpause', id]);
  expect(localCommand(machines[1]!, 'start').args).toEqual(['--host', socket, 'start', 'c'.repeat(64)]);
  expect(() => localCommand(machines[0]!, 'console')).toThrow();
});

test('Colima uses an explicit profile and does not change the active context or persist command options', async () => {
  const run = vi.fn<MachineRun>().mockResolvedValue(rows(
    { name: 'default', status: 'Stopped', cpus: 4, memory: 6 * 1024 ** 3, config: 'private' },
    { name: 'work-1', status: 'Running' },
  ));
  const machines = await scanLocal('colima', run);
  expect(run).toHaveBeenCalledWith('colima', ['list', '--json']);
  expect(machines[0]).toMatchObject({ source: 'colima', kind: 'vm', name: 'default', state: 'stopped',
    detail: '4 vCPU · 6 GiB', powers: ['start'], console: false, preview: false });
  expect(JSON.stringify(machines)).not.toContain('private');
  expect(localCommand(machines[0]!, 'start')).toEqual({ file: 'colima',
    args: ['start', '--profile', 'default', '--activate=false', '--save-config=false', '--ssh-config=false'] });
  expect(localCommand(machines[1]!, 'console')).toEqual({ file: 'colima', args: ['ssh', '--profile', 'work-1'] });
  expect(localCommand(machines[1]!, 'stop')).toEqual({ file: 'colima', args: ['stop', '--profile', 'work-1'] });
});

test('Lima never treats an option, template, path, URL or YAML file as an instance', async () => {
  const run = vi.fn<MachineRun>().mockResolvedValue(rows(
    ...['-f', 'template:docker', '../bad', 'https://example.com', 'new.yaml', 'new.YML', 'a\n', ''].map(name => ({ name, status: 'Stopped' })),
    { name: 'work', status: 'Running', sshConfigFile: '/private/file' },
    { name: 'dev', status: 'Stopped' },
    { name: 'unhealthy', status: 'Broken' },
    { name: 'odd', status: 'New' },
  ));
  const machines = await scanLocal('lima', run);
  expect(run).toHaveBeenCalledWith('limactl', ['list', '--json']);
  expect(machines.map(m => [m.name, m.state, m.powers])).toEqual([
    ['work', 'running', ['stop']], ['dev', 'stopped', ['start']], ['unhealthy', 'error', []], ['odd', 'unknown', []],
  ]);
  expect(localCommand(machines[0]!, 'console')).toEqual({ file: 'limactl', args: ['shell', 'work'] });
  expect(localCommand(machines[0]!, 'stop')).toEqual({ file: 'limactl', args: ['stop', 'work'] });
  expect(localCommand(machines[1]!, 'start')).toEqual({ file: 'limactl', args: ['start', '--tty=false', 'dev'] });
  expect(() => localCommand({ ...machines[1]!, id: 'other.yaml' }, 'start')).toThrow();
  expect(() => localCommand(machines[2]!, 'start')).toThrow();
});

test('an empty inventory is distinct from a failed or malformed listing', async () => {
  expect(await scanLocal('lima', async () => '')).toEqual([]);
  await expect(scanLocal('colima', async () => 'private-config')).rejects.toThrow('Invalid machine list');
  await expect(scanLocal('docker', async () => { throw new Error('unavailable'); })).rejects.toThrow();
});

test('missing hardware counters cannot hide other VMs or print a credential-shaped profile label', async () => {
  const machines = await scanLocal('lima', async () => rows(
    { name: 'stale', status: 'Broken', cpus: 0, memory: 0 },
    { name: 'ghp_hidden', status: 'Running', cpus: 2, memory: 1536 * 1024 ** 2 },
  ));
  expect(machines.map(m => [m.name, m.detail])).toEqual([['stale', undefined], ['Private', '2 vCPU · 1.5 GiB']]);
});
