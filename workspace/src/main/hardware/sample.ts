import type { GpuReading, HardwareReading, MemoryReading, Workload } from '../../shared/hardware';
import { usageLabel } from '../../shared/usage-label';

type Process = { pid: number; parent: number; name: string; app?: string; time: number; memory: number };
export type WorkspaceRoot = { name: string; project?: string };
export type Sample = {
  host: string; model: string; at: number; uptime: number;
  cores: { total: number; idle: number }[];
  busy?: number;
  memory: MemoryReading; graphics: { gpus: GpuReading[]; times: Map<number, number>; instantaneous?: boolean }; processes: Process[];
};

const percent = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
const visible = (s: string) => usageLabel(s, 'Hidden');

/** macOS vm_stat reports compressed physical pages separately from resident anonymous memory. */
export function parseMemory(text: string, total: number, free: number): MemoryReading {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const pages = (key: string) => page * Number(new RegExp('^' + key + ':\\s+(\\d+)', 'm').exec(text)?.[1]);
  const wired = pages('Pages wired down');
  const compressed = pages('Pages occupied by compressor');
  const used = wired + compressed + pages('Anonymous pages');
  if (used >= 0 && used <= total) return { total, used, wired, compressed };
  const available = Number(/^MemAvailable:\s+(\d+) kB/m.exec(text)?.[1]) * 1024;
  return { total, used: total - (available <= total ? available : free), wired: null, compressed: null };
}

/** Apple exposes utilization for the device and execution stages, not individual GPU cores. */
export function parseGraphics(text: string): Sample['graphics'] {
  const gpus: GpuReading[] = [];
  const times = new Map<number, number>();
  const blocks = text.split(/^[ |]*\+-o /m);
  for (const block of blocks) {
    if (block.includes('"PerformanceStatistics"') || block.includes('"gpu-core-count"')) {
      const value = (key: string) => percent(Number(new RegExp('"' + key + ' Utilization %"\\s*=\\s*(\\d+(?:\\.\\d+)?)').exec(block)?.[1]));
      const cores = Number(/"gpu-core-count"\s*=\s*(\d+)/.exec(block)?.[1]);
      gpus.push({ name: 'Apple GPU', cores: cores > 0 && cores < 10000 ? cores : null,
        busy: value('Device'), tiler: value('Tiler'), renderer: value('Renderer') });
    }
    if (!block.startsWith('AGXDeviceUserClient ')) continue;
    const pid = Number(/"IOUserClientCreator"\s*=\s*"pid (\d+),/.exec(block)?.[1]);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    for (const m of block.matchAll(/"accumulatedGPUTime"\s*=\s*(\d+)/g)) {
      const time = Number(m[1]);
      if (Number.isSafeInteger(time)) times.set(pid, (times.get(pid) ?? 0) + time);
    }
  }
  return { gpus, times };
}

/** ps comm, never command/args. Keep app and executable names, discard paths. */
export function parseProcesses(text: string): Process[] {
  const result: Process[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s+(.+)$/.exec(line);
    if (!m || Number(m[1]) <= 0) continue;
    const time = Math.round(((Number(m[4] ?? 0) * 24 + Number(m[5] ?? 0)) * 3600 + Number(m[6]) * 60 + Number(m[7])) * 1000);
    const pid = Number(m[1]), parent = Number(m[2]), memory = Number(m[3]) * 1024;
    if (![time, pid, parent, memory].every(Number.isSafeInteger)) continue;
    const cmd = m[8]!;
    const name = visible(cmd.slice(cmd.lastIndexOf('/') + 1)) || 'Process';
    const app = /(?:^|\/)([^/]+)\.app\/Contents\//.exec(cmd)?.[1];
    result.push({ pid, parent, memory, time, name, app: app ? visible(app) : undefined });
  }
  return result;
}

const sum = (a: number | null, b: number | null) => a === null ? b : a + (b ?? 0);

/** Group once, at the nearest known shell. An app and its nested helpers share one row. */
export function makeReading(now: Sample, previous: Sample | undefined, roots: Map<number, WorkspaceRoot>): HardwareReading {
  const { host, at, uptime, model, memory, graphics } = now;
  const ms = at - (previous?.at ?? 0);
  const before = previous && previous.host === host && previous.uptime <= uptime && ms > 0 && ms < 30_000 ? previous : undefined;
  let ticks = 0, idle = 0;
  const cores = now.cores.map((core, i) => {
    const old = before?.cores[i];
    if (!old) return null;
    const total = core.total - old.total, rest = core.idle - old.idle;
    if (total <= 0 || rest < 0 || rest > total) return null;
    ticks += total;
    idle += rest;
    return 100 * (total - rest) / total;
  });
  const current = new Map(now.processes.map(p => [p.pid, p]));
  const last = new Map(before?.processes.map(p => [p.pid, p]));
  const groups = new Map<string, Workload>();
  const gpu = new Map<number, number>();
  let tracked = 0;
  for (const [pid, time] of graphics.times) {
    const old = graphics.instantaneous ? 0 : before?.graphics.times.get(pid);
    if (old === undefined || time < old || !current.has(pid)) continue;
    if (!graphics.instantaneous && current.get(pid)?.name !== last.get(pid)?.name) continue;
    tracked += time - old;
    gpu.set(pid, time - old);
  }
  for (const p of current.values()) {
    let parent: Process | undefined = p;
    let root: WorkspaceRoot | undefined;
    for (let hop = 0; parent && hop < 64; hop++) {
      root = roots.get(parent.pid);
      if (root || parent.parent < 2 || parent.parent === parent.pid) break;
      parent = current.get(parent.parent);
    }
    const kind = root ? 'workspace' : p.app ? 'app' : 'process';
    const name = root ? visible(root.name) : p.app ?? p.name;
    const project = root?.project && visible(root.project);
    const key = JSON.stringify([kind, project, name]);
    const group: Workload = groups.get(key) ?? { name, kind, project, cpu: null, gpu: null, memory: 0, processes: [] };
    const prev = last.get(p.pid);
    const cpu = prev && prev.name === p.name && p.time >= prev.time ?
      Math.min(100, 100 * (p.time - prev.time) / ms / cores.length) : null;
    const share = tracked && gpu.has(p.pid) ? 100 * gpu.get(p.pid)! / tracked : null;
    group.processes.push({ name: p.name, pid: p.pid, cpu, gpu: share, memory: p.memory });
    group.memory += p.memory;
    group.cpu = sum(group.cpu, cpu);
    group.gpu = sum(group.gpu, share);
    groups.set(key, group);
  }
  // Coarse process clocks can overcount when several workers round up in the same interval.
  for (const group of groups.values()) if (group.cpu !== null && group.cpu > 100) group.cpu = null;
  return {
    host: visible(host), model: visible(model.replace(/ @ (?=\d+(?:\.\d+)?[GMT]Hz$)/i, ' at ')), at, uptime, memory, cores,
    cpu: now.busy ?? (ticks ? 100 * (ticks - idle) / ticks : null),
    gpus: graphics.gpus.map(gpu => ({ ...gpu, name: usageLabel(gpu.name, 'GPU') })), workloads: [...groups.values()],
  };
}
