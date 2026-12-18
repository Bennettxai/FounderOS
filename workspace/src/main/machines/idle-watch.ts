import { readFileSync, writeFileSync } from 'node:fs';
import { MachineKeySchema, type Machine } from '../../shared/machines';
import { miosaOwner, scanMiosa } from './miosa';
import { checkIdle, IDLE_MS, MAX_GAP } from './miosa-idle';
import type { MachineRecord, MachineRun } from './types';

type Observation = { since: number; at: number; status: Machine['idle'] };
export type IdleSettings = { file: string; hasConsole(key: string): boolean };

export function watchIdle({
  file,
  hasConsole,
  run,
  accountOf,
  keyOf,
  busy,
  stop,
}: IdleSettings & {
  run: MachineRun;
  accountOf(scope: string): string;
  keyOf(m: MachineRecord): string;
  busy: Set<string>;
  stop(m: MachineRecord): Promise<void>;
}) {
  let account: string | undefined;
  try {
    account = MachineKeySchema.parse(readFileSync(file, 'utf8').trim());
  } catch {
    /* Off until enabled for this account. */
  }
  // Only the account preference survives a restart. A countdown requires uninterrupted evidence.
  const readings = new Map<string, Observation>();
  let polling = false;
  let revision = 0;
  const blocked = (key: string) => busy.has(key) || hasConsole(key);

  function reset() {
    revision++;
    for (const [key, reading] of readings) {
      if (reading.status !== 'stopping' && reading.status !== 'failed') readings.delete(key);
    }
  }

  async function sample(m: MachineRecord, version: number) {
    const key = keyOf(m);
    const previous = readings.get(key);
    if (previous?.status === 'stopping' && Date.now() - previous.at >= 120_000) previous.status = 'failed';
    if (previous?.status === 'stopping' || previous?.status === 'failed') return;
    const now = Date.now();
    const since =
      previous && typeof previous.status === 'number' && now >= previous.at && now - previous.at <= MAX_GAP
        ? previous.since
        : now;
    const final = now - since >= IDLE_MS;
    const observation: Observation = { since, at: now, status: 'checking' };
    readings.set(key, observation);
    const valid = () =>
      revision === version &&
      readings.get(key) === observation &&
      !blocked(key) &&
      Date.now() >= now &&
      Date.now() - now < 60_000;
    const signal = blocked(key) ? 'busy' : await checkIdle(m, run, final);
    if (signal !== 'idle' || !valid()) {
      observation.status = signal === 'idle' ? 'unknown' : signal;
      return;
    }
    if (!final) {
      observation.status = Math.floor((now - since) / 60_000);
      return;
    }

    // Rescan ownership after the probes. An open, manual action or settings change cancels this sample.
    const latest = (await scanMiosa(run)).records.find((r) => keyOf(r) === key);
    if (!latest || latest.state !== 'running' || !latest.powers.includes('stop') || !valid()) {
      observation.status = 'unknown';
      return;
    }
    const confirmed = await checkIdle(latest, run, true);
    if (confirmed !== 'idle' || !valid()) {
      observation.status = confirmed === 'idle' ? 'unknown' : confirmed;
      return;
    }
    busy.add(key);
    observation.status = 'stopping';
    try {
      await stop(latest);
    } catch {
      observation.status = 'failed';
    } finally {
      busy.delete(key);
    }
  }

  async function poll() {
    if (!account || polling) return;
    const version = revision;
    polling = true;
    try {
      const { scope, records } = await scanMiosa(run);
      if (version !== revision) return;
      const machines = accountOf(scope) === account ? records.filter((m) => m.state === 'running') : [];
      const live = new Map(machines.map((m) => [keyOf(m), m]));
      for (const key of readings.keys()) if (!live.has(key)) readings.delete(key);
      // Bound CLI fan-out even for a large organization.
      const rows = [...live.values()];
      for (let i = 0; i < rows.length && version === revision; i += 3) {
        await Promise.all(rows.slice(i, i + 3).map((m) => sample(m, version)));
      }
    } catch {
      if (version === revision) reset();
    } finally {
      polling = false;
    }
  }

  let timer: NodeJS.Timeout | undefined;
  function start() {
    if (timer) clearInterval(timer);
    if (account) {
      timer = setInterval(() => void poll(), 60_000);
      timer.unref();
      void poll();
    }
  }
  start();
  return {
    enabled: (id: string) => account === id,
    saved: () => account,
    reconcile(id: string | null, machines: Machine[]) {
      if (!account) return;
      if (id !== account) return reset();
      const live = new Set(machines.filter((m) => m.source === 'miosa' && m.state === 'running').map((m) => m.key));
      for (const key of readings.keys()) if (!live.has(key)) readings.delete(key);
    },
    status: (key: string) => readings.get(key)?.status ?? 'checking',
    forget: (key: string) => readings.delete(key),
    async configure(id: string, enabled: boolean) {
      if (enabled ? accountOf((await miosaOwner(run)).scope) !== id : account !== id) return false;
      if (enabled) writeFileSync(file, id, { mode: 0o600 });
      account = enabled ? id : undefined;
      revision++;
      readings.clear();
      start();
      if (!enabled) writeFileSync(file, '', { mode: 0o600 });
      return true;
    },
  };
}
