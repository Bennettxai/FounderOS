import type { Machine } from '../shared/machines';
import type { Machines } from './machines/service';

/** The isolated smoke profile never sees an actual machine or provider. */
export function smokeMachines(): Machines {
  let autoStop = false;
  const vm: Machine = {
    key: 'a'.repeat(64), name: 'Design Studio', kind: 'vm', source: 'miosa', detail: 'Cloud desktop',
    state: 'running', powers: ['stop'], console: false, preview: true,
  };
  const box: Machine = {
    ...vm, key: 'b'.repeat(64), kind: 'sandbox', name: 'site-preview', detail: 'nextjs',
    powers: ['pause', 'stop'], preview: false, console: true,
  };
  const guest = { key:'c'.repeat(64), name:'build-worker', cpus:4, ramGiB:8, state:'stopped' as const };
  const machines: Machine[] = [vm, box, {
    ...vm, key: guest.key, name: guest.name, source: 'mac', detail: '4 vCPU · 8 GiB',
    state: 'stopped', powers: ['start'], preview: false,
  }];
  return {
    macHost: async host => ({
      ok:true, host, ramGiB:host === 'local' ? 48 : 24, cpus:host === 'local' ? 18 : 12,
      installed:true, freeDiskGiB:123, version:'26.5', busy:false, usedGiB:0, usedCpus:0,
      vms:host === 'local' ? [guest] : [],
    }),
    macInstall: async () => ({ok:false, error:'Offline test.'}),
    macSave: async req => {
      if (req.action !== 'resize' || req.key !== guest.key) return {ok:false,error:'Offline test.'};
      guest.ramGiB = req.ramGiB;
      guest.cpus = req.cpus;
      return {ok:true,key:guest.key};
    },
    usage: async () => ({
      ok: true, account: 'e'.repeat(64), plan: 'enterprise', balanceCredits: 2400, monthCredits: 948,
      tokensIn: 480000, tokensOut: 20000, aiCredits: 200, tokenLimit: null, activeVMs: 4, activeSandboxes: 2,
      month: new Date().toISOString().slice(0, 7), fetchedAt: new Date().toISOString(),
    }),
    list: async () => ({ ok: true, machines, account: 'e'.repeat(64), offline: [], autoStop }),
    create: async req => {
      const created = { ...(req.kind === 'vm' ? vm : box), key: 'f'.repeat(64), name: req.name };
      machines.push(created);
      return { ok: true, key: created.key };
    },
    act: async ({ action, key }) => {
      if (action === 'auto-stop-on' || action === 'auto-stop-off') {
        if (key !== 'e'.repeat(64)) return {ok:false, error:'Smoke account changed.'};
        autoStop = action === 'auto-stop-on';
        vm.idle = autoStop ? 17 : undefined;
        box.idle = autoStop ? 'busy' : undefined;
        return {ok:true};
      }
      if (key !== box.key || action === 'open' || !box.powers.includes(action)) return { ok: false, error: 'Smoke only.' };
      box.state = action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'running';
      box.powers = action === 'pause' ? ['resume', 'stop'] : action === 'stop' ? ['resume'] : ['pause', 'stop'];
      box.console = action === 'resume';
      return { ok: true };
    },
    preview: async () => ({ ok: false, error: 'No desktop capture during tests.' }),
    activity: async () => ({
      ok: true, live: true, sampledAt: new Date().toISOString(), cpuPercent: 12, memoryBytes: 104857600,
      memoryLimitBytes: 2147483648, processCount: 1, truncated: false,
      processes: [{ name: 'node', cpuPercent: 12, memoryBytes: 104857600 }],
    }),
    console: async () => null,
  };
}
