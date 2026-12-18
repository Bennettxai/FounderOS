import { z } from 'zod';
import { SESSION_UUID_RE } from '../../shared/ids';
import { usageLabel } from '../../shared/usage-label';
import type { MachineRecord, MachineRun } from './types';

const uuid = z.string().regex(SESSION_UUID_RE);
const owner = z.object({ id: uuid, user: z.object({ id: uuid }) });
const device = z.object({
  id: uuid, owner_user_id: uuid, tenant_id: uuid, kind: z.enum(['sandbox', 'computer']),
  name: z.string().trim().min(1), state: z.string(), running: z.boolean().optional(), template: z.string().optional(),
});

function status(state: string): MachineRecord['state'] {
  switch (state) {
    case 'active': case 'running': return 'running';
    case 'paused': case 'stopped': case 'starting': case 'stopping': case 'error': return state;
    case 'resuming': case 'provisioning': case 'creating': return 'starting';
    case 'pausing': return 'stopping';
    default: return 'unknown';
  }
}

export const orgArgs = (scope: string) => ['--org', scope.split('/')[0]!, '--retries', '0'];

export async function miosaOwner(run: MachineRun) {
  const me = owner.parse(JSON.parse(await run('miosa', ['whoami', '--json', '--retries', '0'])).data);
  return { ...me, scope: me.id + '/' + me.user.id };
}

export async function scanMiosa(run: MachineRun) {
  const me = await miosaOwner(run);
  const { scope } = me;
  const { data } = JSON.parse(await run('miosa', ['device', 'list', '--limit', '500', '--errored', '--json', ...orgArgs(scope)]));
  if (!Array.isArray(data)) throw new Error('Invalid machine list');
  const records: MachineRecord[] = [];
  for (const raw of data) {
    const parsed = device.safeParse(raw);
    if (!parsed.success) continue;
    const d = parsed.data;
    if (d.tenant_id !== me.id || d.owner_user_id !== me.user.id || d.name.toLowerCase() === 'manychat') continue;
    const vm = d.kind === 'computer';
    // A desktop may also have an internal backing sandbox. Never control it separately.
    if (!vm && d.template === 'miosa-computer') continue;
    const reported = status(d.state);
    const inconsistent = reported === 'running' ? d.running === false :
      (reported === 'stopped' || reported === 'paused') && d.running === true;
    const state = inconsistent ? 'unknown' : reported;
    const running = state === 'running';
    const stopped = state === 'stopped' || state === 'paused';
    records.push({
      source: 'miosa', scope, id: d.id, kind: vm ? 'vm' : 'sandbox', name: usageLabel(d.name, 'Private'),
      detail: vm ? 'Cloud desktop' : usageLabel(d.template || 'Cloud sandbox', 'Cloud sandbox'), state,
      powers: running ? (vm ? ['stop'] : ['pause', 'stop'])
        : state === 'paused' && !vm ? ['resume', 'stop'] : stopped ? [vm ? 'start' : 'resume'] : [],
      console: !vm && running, preview: vm && running,
    });
  }
  return { scope, records };
}

/** Only the CLI can supply a viewer link. It is used once and never sent through IPC. */
export function viewerLink(text: string) {
  const url = new URL(text.trim());
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !/^[a-z0-9-]+\.computer\.(founderos\.sh|miosa\.ai)$/.test(url.hostname)) throw new Error('Unknown viewer.');
  return url.toString();
}
