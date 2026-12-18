import { z } from 'zod';
import { SESSION_UUID_RE } from '../../shared/ids';
import { SandboxActivitySchema, SandboxProcessName, type SandboxActivity } from '../../shared/sandbox-activity';
import { orgArgs } from './miosa';
import type { MachineRecord, MachineRun } from './types';

const unavailable = { ok: false as const, error: 'Sandbox activity unavailable.' };
const top = z.object({
  sandbox_id: z.string(), live: z.boolean(), sampled_at: z.iso.datetime().nullish(),
  truncated: z.boolean().optional(), process_count: z.int().nonnegative().optional(),
  sandbox_state: z.string(), processes: z.array(z.object({
    command: z.string(), cpu_percent: z.number().nullish(), rss_kb: z.number().nullish(),
  })).max(200),
});

function processRow(command: string, cpu?: number | null, rss?: number | null) {
  const executable = command.trimStart().split(' ', 1)[0]!.split('/').at(-1);
  const name = SandboxProcessName.safeParse(executable).data ?? 'Process';
  return {
    name, cpuPercent: cpu != null && cpu >= 0 && cpu <= Number.MAX_SAFE_INTEGER ? cpu : null,
    memoryBytes: rss != null && rss >= 0 && Number.isSafeInteger(rss * 1024) ? rss * 1024 : null,
  };
}

function dockerProcesses(text: string) {
  const lines = text.trim().split(/\r?\n/);
  if (!/^PID\s+%CPU\s+RSS\s+COMMAND\s*$/.test(lines.shift() ?? '') || lines.length > 16384) return null;
  const rows = [];
  for (const line of lines) {
    const match = /^\s*\d+\s+(\d+(?:\.\d+)?)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) return null;
    rows.push(processRow(match[3]!, Number(match[1]), Number(match[2])));
  }
  return rows.sort((a, b) => (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1) || (b.memoryBytes ?? -1) - (a.memoryBytes ?? -1));
}

function dockerBytes(text: string) {
  const match = /^(\d+(?:\.\d+)?)(?:([KMGTPE])(i)?)?B$/.exec(text);
  if (!match) return NaN;
  const power = match[2] ? 'KMGTPE'.indexOf(match[2]) + 1 : 0;
  return Math.round(Number(match[1]) * (match[3] ? 1024 : 1000) ** power);
}

function dockerStats(text: string) {
  const match = /^(\d+(?:\.\d+)?)%\s+([^\s/]+)\s*\/\s*(\S+)$/.exec(text.trim());
  if (!match) return null;
  const memoryBytes = dockerBytes(match[2]!);
  const memoryLimitBytes = dockerBytes(match[3]!);
  if (!Number.isSafeInteger(memoryBytes) || !Number.isSafeInteger(memoryLimitBytes) || !memoryLimitBytes) return null;
  return { cpuPercent: Number(match[1]), memoryBytes, memoryLimitBytes };
}

/** The caller has already rechecked the key against the current owned inventory. */
export async function getSandboxActivity(machine: MachineRecord, run: MachineRun): Promise<SandboxActivity> {
  const { id, scope, source } = machine;
  if (machine.kind !== 'sandbox' || machine.state !== 'running') return unavailable;
  try {
    if (source === 'miosa' && SESSION_UUID_RE.test(id) && scope.split('/').length === 2 &&
        scope.split('/').every(part => SESSION_UUID_RE.test(part))) {
      const raw = await run('miosa', ['top', id, '--json', ...orgArgs(scope)]);
      const data = top.parse(JSON.parse(raw).data);
      if (data.sandbox_id !== id) return unavailable;
      return SandboxActivitySchema.parse({
        ok: true, live: data.live && ['running', 'active'].includes(data.sandbox_state), sampledAt: data.sampled_at ?? null,
        cpuPercent: null, memoryBytes: null, memoryLimitBytes: null,
        processCount: data.process_count ?? data.processes.length, truncated: data.truncated === true ||
          data.processes.length === 200 || (data.process_count !== undefined && data.process_count !== data.processes.length),
        processes: data.processes.map(p => processRow(p.command, p.cpu_percent, p.rss_kb)),
      });
    }
    if (source === 'docker' && /^[a-f0-9]{64}$/.test(id) && /^unix:\/\/\/[^?#\p{Cc}]+$/u.test(scope)) {
      const docker = (...args: string[]) => run('docker', ['--host', scope, ...args]).catch(() => '');
      const [stats, rows] = await Promise.all([
        docker('stats', '--no-stream', '--format', '{{.CPUPerc}} {{.MemUsage}}', id).then(dockerStats),
        docker('top', id, '-eo', 'pid,pcpu,rss,comm').then(dockerProcesses),
      ]);
      if (!stats && !rows) return unavailable;
      // Docker stats PIDs includes threads, unlike docker top.
      return SandboxActivitySchema.parse({
        ok: true, live: true, sampledAt: new Date().toISOString(),
        cpuPercent: stats?.cpuPercent ?? null, memoryBytes: stats?.memoryBytes ?? null,
        memoryLimitBytes: stats?.memoryLimitBytes ?? null, processCount: rows?.length ?? null,
        truncated: !!rows && rows.length > 200, processes: rows?.slice(0, 200) ?? [],
      });
    }
  } catch { /* Never pass provider output through IPC. */ }
  return unavailable;
}
