import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { activeLogins, type UsageHistory, type UsagePlan, type UsageReport, type UsageWindow } from '../shared/usage';
import { getJson, type Fetcher } from './backend';
import type { Exec } from './exec';
import { readHead } from './files/read';
import { candidateDirs, findBinary } from './shell-path';
import { readJson } from './workspaces/paradev';

const text = z.string().trim().min(1).max(160);
const timestamp = z.iso.datetime({ offset: true });
const quota = z.object({ usedPercent: z.number().min(0).max(100), resetsAt: timestamp.nullable() });
const tokens = z.int().nonnegative();
const day = z.object({
  day: z.iso.date(), in: tokens, out: tokens, cacheRead: tokens, cacheWrite: tokens,
  costUsd: z.number().nonnegative().nullable().default(null),
});
const provider = z.object({
  plan: text.nullable(), planConflict: z.array(text).max(32).optional(),
  days: z.array(day).max(90).refine(days => days.every((d, i) => !i || d.day > days[i - 1]!.day)).catch([]),
  official: z.object({ session: quota.optional().catch(undefined), weekly: quota.optional().catch(undefined) }).nullable(),
});
const board = z.object({
  generatedAt: timestamp,
  claude: provider.nullable().catch(null),
  codex: provider.nullable().catch(null),
  ollama: z.object({ state: z.enum(['up', 'down']), plan: text.nullable() }).nullable().catch(null),
  errors: z.unknown().optional(),
});
const account = z.object({
  provider: z.enum(['claude', 'codex', 'gemini']), label: text,
  account: text.nullable(), plan: text.nullable(), active: z.boolean(),
  status: z.enum(['ok', 'unavailable', 'not_installed', 'token_expired']),
  ageSeconds: z.number().nonnegative().max(31_536_000).nullish(),
  windows: z.array(quota.extend({ id: text.optional(), label: text })).max(64),
});
const rings = z.object({ schemaVersion: z.literal(1), plans: z.array(account.nullable().catch(null)).max(100) });

type Local = { home: string; pathValue(): Promise<string | null>; isExecutable(file: string): boolean; exec: Exec };

async function readRings(local: Local) {
  const { home } = local;
  const dirs = candidateDirs(await local.pathValue(), home);
  const file = findBinary('cswap', dirs, local.isExecutable);
  if (!file) return null;
  // Older cswap rosters migrate their Keychain store on the first invocation.
  // Leave that one-time migration to the user, even for a quota-only query.
  const root = path.join(home, '.claude-swap-backup');
  const roster = await fs.lstat(path.join(root, 'sequence.json')).catch(e => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (roster) {
    const state = await readHead(path.join(root, '.migrations.json'), 16_384);
    const migrated = z.object({ applied: z.object({ macos_keyring_to_security: text }) });
    if (!state.ok || !migrated.safeParse(readJson(state.buf.toString())).success) return null;
  }
  const result = await local.exec(file, ['rings', '--json'], {
    cwd: home, env: { HOME: home, PATH: dirs.join(path.delimiter) }, maxBytes: 256 * 1024, timeoutMs: 15_000,
  });
  if (result.code !== 0 || result.error || result.timedOut || result.overflow) return null;
  return rings.parse(readJson(result.stdout.toString())).plans;
}

// Only profile names. Do not open Claude config files or scan transcripts.
async function claudeProfiles(home: string): Promise<string[]> {
  const entries = await fs.readdir(home, { withFileTypes: true });
  const profiles = entries.filter(e => e.isDirectory() && /^\.claude-[\w-]{1,48}$/.test(e.name) && e.name !== '.claude-swap-backup');
  const checked = await Promise.all(profiles.slice(0, 32).map(async e =>
    (await fs.lstat(path.join(home, e.name, '.claude.json')).catch(() => null))?.isFile() ? e.name : ''));
  return checked.filter(Boolean).sort();
}

type Sources = { fetcher: Fetcher; base: string; local?: Local; paradevQuota?(verified: () => void): Promise<UsagePlan[] | null> };

async function readUsage({ base, fetcher, local, paradevQuota }: Sources): Promise<UsageReport> {
  let verified = false;
  const [api, rows, profiles, host] = await Promise.all([
    getJson(fetcher, base + '/api/usage', 20_000).then(value => board.parse(value)).catch(() => null),
    local ? readRings(local).catch(() => null) : null,
    local ? claudeProfiles(local.home).catch(() => []) : [],
    paradevQuota?.(() => { verified = true; }).catch(() => null),
  ]);
  const now = Date.now();
  const fetchedAt = new Date(now).toISOString();
  const current = (w: UsageWindow) => !w.resetsAt || Date.parse(w.resetsAt) > now;
  const plans: UsagePlan[] = [];
  const history: UsageHistory[] = [];
  const warnings: string[] = [];
  if (!api) warnings.push('FounderOS token history is unavailable.');
  else if (api.errors || !api.claude?.days.length || !api.codex?.days.length || !api.ollama) warnings.push('Some usage readings are unavailable.');
  if (local && !host?.length && (!rows || rows.includes(null))) warnings.push('Some local account quotas are unavailable.');

  for (const id of ['claude', 'codex', 'gemini'] as const) {
    const usage = id === 'gemini' ? null : api?.[id];
    if (usage?.days.length) history.push({ provider: id, days: usage.days });
    const providerId = id === 'gemini' ? 'antigravity' : id;
    const label = id === 'claude' ? 'Claude Code' : id === 'codex' ? 'Codex' : 'Antigravity';
    const localPlans = (host ?? []).filter(p => p.provider === providerId)
      .map(p => ({ ...p, windows: p.windows.filter(current) }));
    const accounts = (rows ?? []).filter(row => row?.provider === id && row.status !== 'not_installed' &&
      (row.account || row.plan || row.windows.length || row.active || row.status === 'token_expired' || id === 'gemini'));
    for (const row of accounts) {
      if (!row) continue;
      const windows = row.status === 'ok' ? row.windows.filter(current).map(w => ({
        ...w, label: w.label === '5h' ? '5h session' : w.label === '7d' ? 'Weekly' : w.label,
      })) : [];
      // A Keychain login and a profile can have the same email. Keep ambiguous readings separate.
      const candidates = localPlans.filter(p => p.source === 'paradev' && (row.account
        ? p.account?.toLowerCase() === row.account.toLowerCase() : id === 'gemini' && !p.account));
      const match = candidates.length === 1 ? candidates[0] : undefined;
      if (match && (!match.plan || !row.plan || match.plan.toLowerCase() === row.plan.toLowerCase())
          && (match.status === 'ok' || !windows.length)) {
        if (row.active) match.loginActive = true;
        for (const w of windows) {
          if (!match.windows.some(existing => (w.id && existing.id === w.id) ||
            existing.label.toLowerCase() === w.label.toLowerCase())) match.windows.push(w);
        }
        continue;
      }
      localPlans.push({
        provider: providerId, label: id === 'claude' ? row.label : label, account: row.account,
        plan: row.plan, active: row.active, windows,
        status: row.status === 'token_expired' ? 'expired' : windows.length ? 'ok' : 'unavailable',
        capturedAt: windows.length && row.ageSeconds != null ? new Date(now - row.ageSeconds * 1000).toISOString() : null,
      });
    }
    plans.push(...localPlans);
    // The web board sums across hosts and does not identify the individual
    // account behind a quota. Never graft it onto a named account.
    const logins = activeLogins(localPlans);
    const defaults = localPlans.filter(p => p.active);
    const preferred = logins.length ? logins : defaults.length ? defaults : localPlans;
    if (usage && api && !preferred.some(p => p.windows.length)) {
      const windows: UsageWindow[] = [];
      if (usage.official?.session) windows.push({ label: '5h session', ...usage.official.session });
      if (usage.official?.weekly) windows.push({ label: 'Weekly', ...usage.official.weekly });
      const valid = windows.filter(current);
      const tiers = usage.planConflict?.map(t => t.replace(/ \(.+\)$/, ''));
      if (valid.length || !localPlans.length) plans.push({
        provider: id, source: 'device', label, account: null, plan: tiers?.join(' / ') || usage.plan, active: false,
        status: valid.length ? 'ok' : 'unavailable', windows: valid, capturedAt: api.generatedAt,
      });
    }
    if (id === 'claude') {
      for (const profile of profiles) {
        const label = 'Claude · ' + profile.slice('.claude-'.length);
        if (!localPlans.some(p => p.label === label)) plans.push({
          provider: id, source: 'profile', label, account: null, plan: null, active: false,
          status: 'unavailable', windows: [], capturedAt: null,
        });
      }
    }
  }
  plans.push(...(host ?? []).filter(p => p.provider === 'grok' || p.provider === 'opencode'));
  if (api?.ollama) plans.push({
    provider: 'ollama', label: 'Ollama', account: null, plan: api.ollama.plan, active: false,
    status: api.ollama.state === 'up' ? 'ok' : 'offline', windows: [], capturedAt: api.generatedAt,
  });
  const machine = {
    name: os.hostname(), cores: os.availableParallelism(), totalBytes: os.totalmem(), freeBytes: os.freemem(),
    load: os.loadavg()[0]!, uptimeSeconds: os.uptime(),
  };
  return { fetchedAt, localHistoryAvailable: verified || host != null, plans, history, machine, warnings };
}

export function createUsageReader(sources: Sources) {
  let pending: Promise<UsageReport> | null = null;
  return () => pending ??= readUsage(sources).finally(() => { pending = null; });
}
