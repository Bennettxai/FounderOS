import { createHash } from 'node:crypto';
import {
  MACHINE_SOURCES, type Machine, type MachineCreate, type MachineCreated, type MachineInventory,
  type MachinePreview, type MachineRequest, type MiosaUsageResult,
} from '../../shared/machines';
import type { ActionResult } from '../../shared/workspace-data';
import { createMacVMs, type MacDeps } from './mac-vms';
import { candidateDirs, findBinary } from '../shell-path';
import { localCommand, scanLocal } from './local';
import { watchIdle, type IdleSettings } from './idle-watch';
import { orgArgs, scanMiosa, viewerLink } from './miosa';
import { readMiosaUsage } from './miosa-usage';
import { getSandboxActivity } from './sandbox-activity';
import type { MachineCommand, MachinePower, MachineRecord, MachineRun, MachineSource } from './types';

const hash = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const keyOf = (r: MachineRecord) => hash(r.source, r.scope, r.kind, r.id);
const failure = (error: string) => ({ ok: false as const, error });
const unavailable = failure('Machine unavailable or changed. Refresh Devices and check its status.');
const binary = (source: MachineSource) => source === 'lima' ? 'limactl' : source;

export function createMachines(deps: MacDeps & {
  pathValue(): Promise<string | null>; isExecutable(path: string): boolean;
  open(url: string): Promise<void>;
  idle?: IdleSettings;
}) {
  const busy = new Set<string>();
  const macs = createMacVMs(deps, keyOf);
  let sources = new Map<string, MachineSource>();
  let revision = 0;
  const dirs = async () => candidateDirs(await deps.pathValue(), deps.home);
  // Use the signed-in CLI profile and the same local context for reads, actions and PTYs.
  const env = async () => ({
    HOME: deps.home, PATH: (await dirs()).join(':'), LANG: 'en_US.UTF-8',
    MIOSA_NO_UPDATE: '1', MIOSA_NO_UPDATE_NOTICE: '1',
  });
  async function resolve(file: string) {
    const path = findBinary(file, await dirs(), deps.isExecutable);
    if (!path) throw new Error('CLI unavailable.');
    return path;
  }
  async function execute({ file, args }: MachineCommand, timeoutMs = 10000) {
    const out = await deps.exec(await resolve(file), args, {
      cwd: deps.home, env: await env(), timeoutMs, maxBytes: 4 * 1024 * 1024,
    });
    if (out.code !== 0 || out.overflow || out.timedOut || out.error) throw new Error('Command failed.');
    return out.stdout;
  }
  const run: MachineRun = async (file, args) => (await execute({ file, args })).toString();
  async function power(m:MachineRecord, action:MachinePower) {
    const command = m.source === 'miosa' ? {
      file: 'miosa', args: [...(m.kind === 'vm' ? ['computer'] : []), action, m.id,
        ...(m.kind === 'vm' && action === 'stop' ? ['--yes'] : []), '--json', ...orgArgs(m.scope)],
    } : localCommand(m, action);
    await execute(command, 120000);
  }
  const idle = deps.idle && watchIdle({ ...deps.idle, run, accountOf:hash, keyOf, busy, stop:m => power(m,'stop') });
  const scan = async (source: MachineSource) => {
    if (source === 'miosa') return scanMiosa(run);
    const records = source === 'mac' || source === 'mini'
      ? await macs.scan(source === 'mac' ? 'local' : 'mini') : await scanLocal(source, run);
    return { scope: null, records };
  };

  async function list(): Promise<MachineInventory> {
    const n = ++revision;
    const paths = await dirs();
    const installed: MachineSource[] = MACHINE_SOURCES.filter(source => findBinary(binary(source), paths, deps.isExecutable));
    if (macs.enabled.has('local')) installed.push('mac');
    if (macs.enabled.has('mini')) installed.push('mini');
    const results = await Promise.allSettled(installed.map(scan));
    const machines: Machine[] = [];
    const offline: MachineSource[] = [];
    let account: string | null = null;
    const next = new Map<string, MachineSource>();
    for (const [i, result] of results.entries()) {
      if (result.status === 'rejected') { offline.push(installed[i]!); continue; }
      if (result.value.scope) account = hash(result.value.scope);
      for (const record of result.value.records) {
        const key = keyOf(record);
        if (next.has(key)) continue;
        const { scope, id, ...visible } = record;
        const machine: Machine = { key, ...visible };
        if (record.source === 'miosa' && record.state === 'running' && account && idle?.enabled(account))
          machine.idle = idle.status(key);
        machines.push(machine);
        next.set(key, record.source);
      }
    }
    if (n === revision) {
      sources = next;
      idle?.reconcile(account,machines);
    }
    return { ok: true, machines, offline, account, ...(account && idle && {autoStop:idle.enabled(account)}),
      ...(!account && idle?.saved() && {savedIdleAccount:idle.saved()}) };
  }

  // An old canvas reference is never itself authority to start, connect or capture.
  const reading = new Map<MachineSource, ReturnType<typeof scan>>();
  async function current(key: string, live = false) {
    const source = sources.get(key);
    if (!source) return;
    // Share only overlapping live reads, never cached results or authority for a write.
    const request = live ? reading.get(source) ?? scan(source).finally(() => reading.delete(source)) : scan(source);
    if (live) reading.set(source, request);
    return (await request).records.find(m => keyOf(m) === key);
  }

  async function act({ key, action }: MachineRequest): Promise<ActionResult> {
    if (busy.has(key)) return failure('A request for this machine is already running.');
    busy.add(key);
    try {
      if (action === 'auto-stop-on' || action === 'auto-stop-off') {
        return await idle?.configure(key,action === 'auto-stop-on') ? {ok:true} : unavailable;
      }
      idle?.forget(key);
      const source = sources.get(key);
      if (source === 'mac' || source === 'mini')
        return action === 'start' || action === 'stop' ? await macs.power(source === 'mac' ? 'local' : 'mini', key, action) : unavailable;
      const m = await current(key);
      if (!m) return unavailable;
      if (action === 'open') {
        if (!m.preview || m.source !== 'miosa') return unavailable;
        const link = await run('miosa', ['computer', 'desktop-url', m.id, '--ttl', '120', ...orgArgs(m.scope)]);
        await deps.open(viewerLink(link));
      } else {
        if (!m.powers.includes(action)) return unavailable;
        await power(m, action);
      }
      return { ok: true };
    } catch {
      return failure('Could not confirm the request. Refresh the machine before trying again.');
    } finally { busy.delete(key); }
  }

  async function create({ name, account, kind, size }: MachineCreate): Promise<MachineCreated> {
    const lock = 'create/' + name;
    if (busy.has(lock)) return failure('A request with this name is already running.');
    busy.add(lock);
    try {
      const { scope, records } = await scanMiosa(run);
      if (hash(scope) !== account) return failure('MIOSA account changed. Refresh Devices.');
      if (records.some(r => r.name === name)) return failure('That name is already in use.');
      const args = [...(kind === 'vm' ? ['computer'] : []), 'create', name, '--size', size,
        '--no-env', '--json', ...orgArgs(scope)];
      await execute({ file: 'miosa', args }, 120000);
      const after = await scanMiosa(run);
      const matches = after.records.filter(r => r.name === name && r.kind === kind && r.scope === scope);
      if (matches.length !== 1) return failure('Creation requested. Refresh Devices to find it before creating another.');
      return { ok: true, key: keyOf(matches[0]!) };
    } catch {
      return failure('Creation could not be confirmed. Check MIOSA before trying again.');
    } finally { busy.delete(lock); }
  }

  async function preview(key: string): Promise<MachinePreview> {
    try {
      const m = await current(key, true);
      if (!m?.preview || m.source !== 'miosa') return unavailable;
      const frame = await execute({ file: 'miosa', args: [
        'computer', 'screenshot', m.id, '--format', 'jpeg', '--quality', '55', ...orgArgs(m.scope),
      ] });
      if (frame[0] === 255 && frame[1] === 216 && frame[2] === 255)
        return { ok: true, image: 'data:image/jpeg;base64,' + frame.toString('base64') };
    } catch { /* No provider messages or URLs in the renderer. */ }
    return failure('Preview unavailable. Check that the desktop is running.');
  }

  async function consoleCommand(key: string) {
    if (busy.has(key)) return null;
    idle?.forget(key);
    try {
      const m = await current(key);
      if (!m?.console) return null;
      if (m.source === 'mac' || m.source === 'mini') return macs.consoleCommand(m);
      const { file, args } = m.source === 'miosa'
        ? { file: 'miosa', args: ['console', m.id, ...orgArgs(m.scope)] } : localCommand(m, 'console');
      return { file: await resolve(file), args, env: await env() };
    } catch { return null; }
  }

  async function usage(): Promise<MiosaUsageResult> {
    try {
      const { scope, ...metrics } = await readMiosaUsage(run);
      return { ok: true, account: hash(scope), ...metrics };
    } catch { return failure('MIOSA usage unavailable. Check your CLI sign-in and refresh.'); }
  }

  async function activity(key: string) {
    try {
      const m = await current(key, true);
      if (!m?.console || m.kind !== 'sandbox' || m.state !== 'running') return unavailable;
      return await getSandboxActivity(m, run);
    } catch { return unavailable; }
  }

  return { list, act, create, preview, activity, console: consoleCommand, usage,
    macHost: macs.macHost, macSave: macs.macSave, macInstall: macs.macInstall };
}

export type Machines = ReturnType<typeof createMachines>;
