import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { WORKSPACE_ID_RE } from '../shared/ids';
import type { LocalHistory, UsagePlan, UsageRange } from '../shared/usage';
import type { Exec } from './exec';
import { usageLabel } from '../shared/usage-label';
import { readHead } from './files/read';
import { readJson } from './workspaces/paradev';

const identity = z.object({
  organizationId: z.uuid(), pid: z.int().positive(),
  endpoint: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/),
});
const status = identity.extend({ healthy: z.literal(true), running: z.literal(true) });
const manifest = identity.extend({ authToken: z.string().min(1).max(8192) });
const text = z.string().trim().min(1).max(160);
const names = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', grok: 'Grok', opencode: 'OpenCode' };
const account = z.object({
  agent: z.enum(['claude', 'codex', 'agy', 'grok', 'opencode']),
  sourceLabel: text, email: text.nullable(), plan: text.nullable(), isDefault: z.boolean(),
  fetchedAt: z.iso.datetime({ offset: true }).nullable().catch(null),
  status: z.enum(['ok', 'unavailable', 'token_expired', 'token_stale', 'signed_out']),
  windows: z.array(z.object({
    id: text.optional(), label: text, usedPercent: z.number().min(0).max(100), resetsAt: z.iso.datetime({ offset: true }).nullable(),
  })).max(64),
});
const count = z.int().nonnegative();
const money = z.number().nonnegative().max(1e12);
const amount = z.object({ tokens: count, usd: money });
const agent = z.enum(['claude', 'codex', 'agy', 'grok', 'opencode', 'cursor', 'copilot', 'pi', 'omp', 'fx', 'muse', 'devin', 'hermes']);
const displayName = (fallback: string) => text.transform(name => usageLabel(name, fallback));

// Keep only bounded aggregate rows. Drilldowns contain session prompts and IDs.
function breakdown<T extends z.ZodType>(schema: T, limit: number) {
  return z.preprocess(value => Array.isArray(value) ? value.slice(0, limit) : [],
    z.array(schema.nullable().catch(null)).transform(rows => rows.filter(row => row !== null))).optional();
}

const history = z.object({
  days: z.literal([7, 30, 90]),
  buckets: z.array(z.object({
    day: z.iso.date(),
    agents: z.partialRecord(agent, amount),
  })).max(90),
  models: breakdown(amount.extend({ agent, model: displayName('Hidden model'), approximate: z.boolean() }), 128),
  projects: breakdown(amount.extend({ project: displayName('Hidden workspace') }), 1000),
  totals: z.object({
    usd: money.optional(), tokens: count.optional(),
    uncachedInput: count, cachedInput: count, cacheWrite: count, output: count,
    cacheSavingsUsd: money, approximate: z.boolean(),
  }),
});

function plan(row: z.infer<typeof account>): UsagePlan {
  const provider = row.agent === 'agy' ? 'antigravity' : row.agent;
  const profile = row.sourceLabel.match(/^~\/\.(?:claude|codex)-([\w-]+)$/)?.[1];
  const label = profile ? (provider === 'claude' ? 'Claude' : names[row.agent]) + ' · ' + profile : names[row.agent];
  const windows = row.status === 'ok' ? row.windows.map(w => ({ ...w, label: w.label.replace(/ [\u2013\u2014] /g, ' · ') })) : [];
  return {
    provider, source: 'paradev', label, account: row.email, plan: row.plan, active: row.isDefault, windows,
    status: row.status === 'token_stale' ? 'stale' : row.status === 'token_expired' ? 'expired'
      : row.status === 'signed_out' ? 'signed_out' : windows.length ? 'ok' : 'unavailable',
    capturedAt: row.fetchedAt,
  };
}

const sessions = z.object({ sessions: z.array(z.object({
  pid: z.int().positive(), workspaceId: z.string().regex(WORKSPACE_ID_RE),
}).nullable().catch(null)).max(8192) });

/** Read-only metrics on the current local Paradev host. No host or account key crosses IPC. */
export function createParadevUsage(home: string, exec: Exec, get = fetch) {
  async function read(request?: UsageRange | 'sessions', verified?: () => void) {
    const days = typeof request === 'number' ? request : undefined;
    const root = path.join(home, '.paradev');
    const result = await exec(path.join(root, 'bin/paradev'), ['status', '--json'], {
      cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin' },
      timeoutMs: 8000, maxBytes: 16_384,
    });
    if (result.code !== 0 || result.error || result.overflow || result.timedOut) return null;
    const host = status.parse(readJson(result.stdout.toString()));
    const file = path.join(root, 'host', host.organizationId, 'manifest.json');
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || await fs.realpath(file) !== file) return null;
    const head = await readHead(file, 16_384);
    if (!head.ok || head.size > head.buf.length) return null;
    const info = manifest.parse(JSON.parse(head.buf.toString()));
    if (host.pid !== info.pid || host.organizationId !== info.organizationId || host.endpoint !== info.endpoint) return null;
    verified?.();
    const procedure = days ? 'usage.history' : 'usage.quota';
    const input = encodeURIComponent(JSON.stringify({ json: days ? { days } : {} }));
    const resource = request === 'sessions' ? '/terminal/resource-sessions' : '/trpc/' + procedure + '?input=' + input;
    const response = await get(host.endpoint + resource, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(days ? 120_000 : request === 'sessions' ? 2500 : 16_000),
      headers: { Authorization: 'Bearer ' + info.authToken },
    });
    if (!response.ok || !response.body) return null;
    const chunks: Buffer[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      size += chunk.byteLength;
      if (size > (days ? 8 * 1024 * 1024 : 256 * 1024)) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(chunk));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    return (request === 'sessions' ? body : body?.result?.data?.json) as unknown;
  }

  const pending = new Map<UsageRange, Promise<LocalHistory | null>>();
  return {
    sessions: () => read('sessions').then(raw => sessions.parse(raw).sessions.filter(row => row !== null)).catch(() => []),
    quota: (verified?: () => void) => read(undefined, verified).then(raw => z.array(account.nullable().catch(null)).max(100).parse(raw)
      .flatMap(row => row ? [plan(row)] : [])).catch(() => null),
    history(days: UsageRange) {
      const current = pending.get(days);
      if (current) return current;
      const query = read(days).then(raw => {
        const data = history.parse(raw);
        return data.days === days && data.buckets.length === days &&
          data.buckets.every((b, i) => !i || b.day > data.buckets[i - 1]!.day) ? data : null;
      }).catch(() => null).finally(() => pending.delete(days));
      pending.set(days, query);
      return query;
    },
  };
}
