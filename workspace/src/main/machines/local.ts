import { z } from 'zod';
import { usageLabel } from '../../shared/usage-label';
import type { MachineSource, MachineRecord, MachinePower, MachineRun, MachineCommand } from './types';

const socket = /^unix:\/\/\/[^?#\p{Cc}]+$/u;
const container = /^[a-f0-9]{64}$/;
// Lima also accepts a template, URL or YAML file in place of an instance name.
const instance = /^(?!.*\.ya?ml$)[a-z0-9][a-z0-9._-]{0,127}$/i;
const rowSchema = z.object({
  id: z.string().optional(), name: z.string(), status: z.string(),
  cpus: z.number().int().nonnegative().nullish(), memory: z.number().nonnegative().nullish(),
});

function stateOf(status: string): MachineRecord['state'] {
  switch (status.toLowerCase()) {
    case 'running': return 'running';
    case 'paused': return 'paused';
    case 'created': case 'exited': case 'stopped': return 'stopped';
    case 'starting': case 'restarting': return 'starting';
    case 'stopping': return 'stopping';
    case 'dead': case 'broken': case 'error': return 'error';
    default: return 'unknown';
  }
}

export async function scanLocal(source: Exclude<MachineSource, 'miosa'|'mac'|'mini'>, run: MachineRun): Promise<MachineRecord[]> {
  const docker = source === 'docker';
  let scope = 'local';
  let output: string;
  if (docker) {
    scope = (await run('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])).trim();
    if (!socket.test(scope)) throw new Error('Select a local Docker context.');
    output = await run('docker', ['--host', scope, 'ps', '--all', '--no-trunc', '--format',
      '{"id":{{json .ID}},"name":{{json .Names}},"status":{{json .State}}}']);
  } else {
    output = await run(source === 'lima' ? 'limactl' : 'colima', ['list', '--json']);
  }

  const machines: MachineRecord[] = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    let row: z.infer<typeof rowSchema>;
    try { row = rowSchema.parse(JSON.parse(line)); }
    catch { throw new Error('Invalid machine list.'); }
    const id = docker ? row.id : row.name;
    if (!id || !(docker ? container : instance).test(id)) continue;
    const state = stateOf(row.status);
    const powers: MachinePower[] = [];
    if (docker && state === 'running') powers.push('pause');
    if (docker && state === 'paused') powers.push('resume');
    // Stopping a Docker container started with --rm also deletes its writable layer.
    if (!docker && state === 'running') powers.push('stop');
    if (state === 'stopped') powers.push('start');
    const detail = row.cpus && row.memory
      ? `${row.cpus} vCPU · ${Number((row.memory / 1024 ** 3).toFixed(1))} GiB` : undefined;
    machines.push({ source, kind: docker ? 'sandbox' : 'vm', scope, id, name: usageLabel(row.name, 'Private'),
      state, detail, powers, console: state === 'running', preview: false });
  }
  return machines;
}

export function localCommand(machine: MachineRecord, action: MachinePower | 'console'): MachineCommand {
  const { source, scope, id } = machine;
  if (action === 'console' ? !machine.console : !machine.powers.includes(action)) throw new Error('Action unavailable.');
  if (source === 'docker' && socket.test(scope) && container.test(id)) {
    const command = action === 'console' ? ['exec', '-it', id, 'sh'] : [action === 'resume' ? 'unpause' : action, id];
    return { file: 'docker', args: ['--host', scope, ...command] };
  }
  if (!instance.test(id)) throw new Error('Invalid instance.');
  if (source === 'lima') {
    const args = action === 'start' ? ['start', '--tty=false', id] : [action === 'console' ? 'shell' : action, id];
    return { file: 'limactl', args };
  }
  if (source === 'colima') {
    const args = [action === 'console' ? 'ssh' : action, '--profile', id];
    if (action === 'start') args.push('--activate=false', '--save-config=false', '--ssh-config=false');
    return { file: 'colima', args };
  }
  throw new Error('Invalid local machine.');
}
