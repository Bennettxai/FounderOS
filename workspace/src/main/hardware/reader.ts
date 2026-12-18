import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SSH_TARGET, type HardwareResult, type HardwareSources } from '../../shared/hardware';
import { readHead } from '../files/read';
import type { Exec } from '../exec';
import { makeReading, parseGraphics, parseMemory, parseProcesses, type Sample, type WorkspaceRoot } from './sample';
import { readRemote } from './remote';

/** Suggest only the configured board host if a literal SSH alias for it already exists. */
export async function readSources(home: string, baseUrl: string): Promise<HardwareSources> {
  const none = { aliases: [], suggested: null };
  const file = path.join(home, '.ssh/config');
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o022)) return none;
  const head = await readHead(file, 256 * 1024);
  if (!head.ok) return none;
  const names = new Set<string>();
  const board = new URL(baseUrl).hostname;
  const short = board.split('.')[0]!;
  let inBoard = false;
  let destination: string | undefined;
  for (const line of head.buf.toString().split('\n')) {
    const match = /^\s*host(?:\s*=\s*|\s+)([^#]+)/i.exec(line);
    if (match) {
      const hosts = match[1]!.trim().split(/\s+/);
      inBoard = hosts.includes(short) && hosts.every(name => SSH_TARGET.test(name));
      for (const name of hosts) if (!name.includes('@') && SSH_TARGET.test(name)) names.add(name);
    } else if (/^\s*match\s/i.test(line)) {
      inBoard = false;
    } else if (inBoard) {
      destination ??= /^\s*hostname(?:\s*=\s*|\s+)([^\s#]+)/i.exec(line)?.[1]?.toLowerCase();
    }
  }
  const aliases = [...names].sort();
  return { aliases, suggested: destination === board ? short : null };
}

type ReaderDeps = { home: string; exec: Exec; roots(): Promise<Map<number, WorkspaceRoot>>; now?(): number };

async function local({ home, exec }: ReaderDeps): Promise<Sample> {
  const command = async (file: string, args: string[]) => {
    const r = await exec(file, args, {
      cwd: home, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' }, maxBytes: 4 * 1024 * 1024, timeoutMs: 3000,
    });
    return r.code === 0 && !r.error && !r.timedOut && !r.overflow ? r.stdout.toString() : '';
  };
  const [ps, vm, device] = await Promise.all([
    command('/bin/ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,comm=']),
    process.platform === 'darwin' ? command('/usr/bin/vm_stat', []) : fs.readFile('/proc/meminfo', 'utf8').catch(() => ''),
    process.platform === 'darwin' ? command('/usr/sbin/ioreg', ['-r', '-c', 'AGXAccelerator', '-l', '-w0']) : '',
  ]);
  const cpus = os.cpus();
  const processes = parseProcesses(ps);
  if (!cpus.length || !processes.length) throw Error('Local metrics unavailable.');
  const cores = cpus.map(({ times: t }) => ({ idle: t.idle, total: t.idle + t.nice + t.sys + t.irq + t.user }));
  return {
    at: Date.now(), host: os.hostname(), model: cpus[0]!.model, uptime: os.uptime(), cores, processes,
    memory: parseMemory(vm, os.totalmem(), os.freemem()), graphics: parseGraphics(device),
  };
}

/** Only views ask for readings. Share simultaneous requests and keep one baseline per active machine. */
export function createHardwareReader(deps: ReaderDeps) {
  const previous = new Map<string | null, Sample>();
  const pending = new Map<string | null, Promise<HardwareResult>>();
  const now = deps.now ?? Date.now;
  async function sample(alias: string | null): Promise<HardwareResult> {
    const active = pending.get(alias);
    if (active) return active;
    if (pending.size >= 16) return { ok: false, error: 'Waiting for other machines to respond.' };
    for (const [id, value] of previous) if (now() - value.at > 30_000) previous.delete(id);
    const data = (alias === null ? local(deps) : readRemote(alias, deps.exec, deps.home))
      .then(next => ({ ...next, at: now() }));
    const roots = alias === null ? deps.roots().catch(() => new Map()) : new Map<number, WorkspaceRoot>();
    const request = Promise.all([data, roots]).then(([next, groups]) => {
      const reading = makeReading(next, previous.get(alias), groups);
      previous.set(alias, next);
      return { ok: true as const, reading };
    }).catch(() => ({
      ok: false as const, error: alias === null ? 'Could not read system activity. Retry in a moment.'
        : 'No reading. Check that this Mac or Linux host is online and already accepts SSH from this Mac without a prompt.',
    })).finally(() => pending.delete(alias));
    pending.set(alias, request);
    return request;
  }
  return { sample };
}
