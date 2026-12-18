import { z } from 'zod';

// Process command lines and even executable names can be arbitrary user data.
const names = new Set([
  'Process', 'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno', 'python', 'python3', 'uv', 'pip',
  'java', 'go', 'ruby', 'php', 'rustc', 'cargo', 'bash', 'sh', 'zsh', 'fish', 'tmux', 'git',
  'claude', 'codex', 'vite', 'next', 'nginx', 'postgres', 'redis-server', 'mysqld', 'code-server',
  'systemd', 'sshd', 'dbus-daemon', 'tini', 'supervisord', 'sleep', 'cron', 'chromium', 'chrome',
]);
export const SandboxProcessName = z.string().refine(name => names.has(name));
// Both providers report CPU as a percentage of one core.
const percent = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();
const count = z.int().nonnegative().nullable();
const process = z.strictObject({ name: SandboxProcessName, cpuPercent: percent, memoryBytes: count });
export const SandboxActivitySchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true), live: z.boolean(), sampledAt: z.iso.datetime().nullable(),
    cpuPercent: percent, memoryBytes: count, memoryLimitBytes: count, processCount: count,
    truncated: z.boolean(), processes: z.array(process).max(200),
  }),
  z.strictObject({ ok: z.literal(false), error: z.string().max(160) }),
]);
export type SandboxActivity = z.infer<typeof SandboxActivitySchema>;
