import { z } from 'zod';
import desktopProbe from './desktop-idle.py?raw';
import { getSandboxActivity } from './sandbox-activity';
import { orgArgs } from './miosa';
import type { MachineRecord, MachineRun } from './types';

export const IDLE_MS = 30 * 60_000;
export const MAX_GAP = 90_000;
const stamp = z.iso.datetime({ offset: true });
const cpu = z.number().nonnegative();
const metrics = z.object({
  computer_id: z.string(),
  resources: z.object({ available: z.literal(true) }),
  current: z.object({ cpu_percent: cpu, uptime_sec: cpu }),
  series: z.object({ cpu_percent: z.array(z.object({ t: stamp, v: cpu })) }),
});
const age = (t: unknown) => Date.now() - Date.parse(stamp.parse(t));
const quiet = new Set(['systemd', 'tini', 'dbus-daemon', 'sshd', 'cron', 'supervisord']);

const common = z.object({
  id: z.string(),
  tenant_id: z.string(),
  ready: z.literal(true),
  always_on: z.boolean(),
  name: z.string().optional(),
  setup_status: z.string().nullish(),
});
const computer = common.extend({
  owner_user_id: z.string(),
  status: z.string(),
  persist_disk: z.string(),
  agent_session_id: z.string().nullable(),
  agent_status: z.string(),
});
const sandbox = common.extend({
  owner_id: z.string(),
  state: z.literal('running'),
  host_reachable: z.literal(true),
  persistent: z.boolean(),
  checkpoint_pending: z.boolean(),
  deletion_pending: z.boolean(),
  started_at: stamp,
  last_activity_at: stamp,
  agent_session_id: z.string().nullish(),
  services: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).nullable(),
});

export async function checkIdle(
  m: MachineRecord,
  run: MachineRun,
  final = false,
): Promise<'idle' | 'busy' | 'protected' | 'unknown'> {
  if (m.source !== 'miosa' || m.state !== 'running' || m.name.toLowerCase() === 'manychat') return 'protected';
  const { scope, id, kind } = m;
  const org = orgArgs(scope);
  const cli = async (...args: string[]) => JSON.parse(await run('miosa', [...args, '--json', ...org])).data;
  const get = async (path: string) => JSON.parse(await run('miosa', ['api', 'GET', path, ...org]));
  const since = final ? IDLE_MS : MAX_GAP;
  try {
    const vm = kind === 'vm';
    const data = vm ? computer.parse(await cli('computer', 'get', id)) : sandbox.parse(await get('/sandboxes/' + id));
    const owner = 'owner_user_id' in data ? data.owner_user_id : data.owner_id;
    if (data.id !== id || data.tenant_id + '/' + owner !== scope || data.name?.trim().toLowerCase() === 'manychat')
      return 'unknown';
    if (data.always_on || ('persist_disk' in data ? data.persist_disk !== 'full' : !data.persistent)) return 'protected';
    if (
      data.agent_session_id ||
      (data.setup_status && !['ready', 'completed', 'complete', 'succeeded'].includes(data.setup_status))
    )
      return 'busy';
    if ('owner_user_id' in data) {
      if (!['active', 'running'].includes(data.status) || !['idle', 'ready'].includes(data.agent_status)) return 'busy';
      const sample = metrics.parse(await get('/computers/' + id + '/metrics?window=1h'));
      if (sample.computer_id !== id || !sample.series.cpu_percent.some((p) => age(p.t) >= 0 && age(p.t) <= MAX_GAP))
        return 'unknown';
      if (
        sample.current.uptime_sec * 1000 < since ||
        sample.current.cpu_percent >= 1 ||
        sample.series.cpu_percent.some((p) => age(p.t) <= since && p.v >= 1)
      )
        return 'busy';
      const signal = await run('miosa', [
        'computer',
        'exec',
        id,
        '--auto-wake=false',
        ...org,
        '--',
        'python3',
        '-I',
        '-S',
        '-c',
        desktopProbe,
        String(since),
      ]);
      if (signal.trim() !== 'idle') return signal.trim() === 'busy' ? 'busy' : 'unknown';
    } else {
      if (
        data.checkpoint_pending ||
        data.deletion_pending ||
        Object.keys(data.services ?? {}).length ||
        age(data.started_at) < since ||
        age(data.last_activity_at) < since
      )
        return 'busy';
      const top = await getSandboxActivity(m, run);
      if (
        !top.ok ||
        !top.live ||
        !top.processes.length ||
        top.truncated ||
        age(top.sampledAt) < 0 ||
        age(top.sampledAt) > MAX_GAP
      )
        return 'unknown';
      if (top.processes.some((p) => !quiet.has(p.name) || p.cpuPercent === null || p.cpuPercent >= 1)) return 'busy';
    }

    const jobs = async (...filter: string[]) =>
      z.array(z.unknown()).parse(await cli('run', 'list', '--target', id, '--limit', '1', ...filter));
    // Older runs can remain active behind a more recent completed run.
    const [latest, running, queued] = await Promise.all([jobs(), jobs('--status', 'running'), jobs('--status', 'queued')]);
    if (running.length || queued.length) return 'busy';
    if (latest.length) {
      const last = z
        .object({
          status: z.enum(['succeeded', 'failed', 'canceled']),
          finished_at: stamp.nullish(),
          canceled_at: stamp.nullish(),
        })
        .parse(latest[0]);
      if (age(last.finished_at ?? last.canceled_at) < since) return 'busy';
    }
    return 'idle';
  } catch {
    return 'unknown';
  }
}
