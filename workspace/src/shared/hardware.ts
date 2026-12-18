export const SSH_TARGET = /^(?:[a-z0-9][a-z0-9._-]{0,62}@)?[a-z0-9][a-z0-9._-]{0,252}$/i;

/** All percentages use a 0..100 scale. Null means a counter was unavailable. */
export type MemoryReading = { total: number; used: number; wired: number | null; compressed: number | null };
export type GpuReading = {
  name: string; cores: number | null; busy: number | null; renderer?: number | null; tiler?: number | null;
  memory?: { total: number; used: number };
};

export type ResourceUse = {
  name: string;
  /** Percent of machine capacity across all CPU cores. */
  cpu: number | null;
  /** Share of measured GPU time, independent of whole-device utilization. */
  gpu: number | null;
  /** Resident bytes. Shared pages can be counted by more than one process. */
  memory: number;
};

export type Workload = ResourceUse & {
  kind: 'workspace' | 'app' | 'process';
  project?: string;
  processes: Array<ResourceUse & { pid: number }>;
};

export type HardwareReading = {
  host: string; model: string; at: number; uptime: number;
  cpu: number | null; cores: (number | null)[];
  memory: MemoryReading; gpus: GpuReading[]; workloads: Workload[];
};
export type HardwareResult = { ok: true; reading: HardwareReading } | { ok: false; error: string };
export type HardwareSources = { aliases: string[]; suggested: string | null };
