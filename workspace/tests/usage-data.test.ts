import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createUsageReader } from '../src/main/usage';
import { smokeUsage } from '../src/main/smoke-space';
import { planRings } from '../src/renderer/shell/plan-usage';
import type { Exec } from '../src/main/exec';
import type { UsagePlan } from '../src/shared/usage';

const base = 'https://mini.test/app';
const date = '2026-12-13T09:00:00Z';
const weekly = { usedPercent: 14, resetsAt: '2100-01-03T01:00:00Z' };
const day = { day: '2026-12-13', in: 40, out: 15, cacheRead: 30, cacheWrite: 20 };
const plan = { plan: 'Max', days: [day], official: { weekly } };
const board = {
  generatedAt: date,
  claude: plan,
  codex: { ...plan, plan: 'Pro' },
  ollama: { state: 'up', plan: 'Local' },
};
const claude = {
  provider: 'claude', label: 'Claude 1', plan: 'Max', status: 'ok', active: true,
  account: 'personal@example.test', ageSeconds: 30, windows: [
    { label: '5h', usedPercent: 29.4, resetsAt: null }, { label: '7d', ...weekly },
    { label: 'Weekly · model', ...weekly, usedPercent: 24 },
  ],
};

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'bos-usage-')); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

function fixture(body: unknown, rows: unknown[], host?: UsagePlan[]) {
  const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => body }));
  const exec = vi.fn<Exec>(async () => ({
    code: 0, error: null, timedOut: false, overflow: false, stderr: 'private text',
    stdout: Buffer.from(JSON.stringify({ schemaVersion: 1, plans: rows })),
  }));
  const local = { home, exec, pathValue: async () => '/bin', isExecutable: (path: string) => path === '/bin/cswap' };
  return { read: createUsageReader({ base, fetcher, local, paradevQuota: async () => host ?? null }), exec, fetcher };
}

describe('usage readings for the desktop', () => {
  test('packaged smoke exercises a current quota and daily tokens without live usage credentials', async () => {
    const read = createUsageReader({ base, fetcher: smokeUsage });
    const { history, plans } = await read();
    expect(history[0]?.days[0]?.in).toBeGreaterThan(0);
    expect(plans[0]?.windows[0]?.label).toBe('Weekly');
  });

  test('a different active login takes priority over the default even after matching a named profile', async () => {
    const primary: UsagePlan = {
      provider: 'claude', source: 'paradev', account: 'other@example.test', label: 'Claude Code', active: true,
      status: 'ok', plan: 'Max', windows: [{ ...weekly, label: 'Weekly', usedPercent: 20 }], capturedAt: null,
    };
    for (const value of [88, 9]) {
      const profile = { ...primary, account: claude.account, active: false, label: 'Claude · work',
        windows: [{ ...weekly, label: 'Weekly', usedPercent: value }] };
      const { plans } = await fixture(board, [{ ...claude, windows: [{ ...weekly, label: '7d', usedPercent: value }] }], [primary, profile]).read();
      expect(plans[0]).toEqual(primary);
      expect(plans[1]).toMatchObject({ loginActive: true, active: false });
      expect(planRings(plans, Date.now()).find(r => r.plan.provider === 'claude')?.window.usedPercent).toBe(value);
    }
    const { plans } = await fixture(board, [{ ...claude, ageSeconds: null }], [primary]).read();
    expect(plans[1]!.capturedAt).toBeNull();
  });

  test('a validated local host can report history independently of quota failure', async () => {
    const { fetcher } = fixture(board, []);
    const report = await createUsageReader({ base, fetcher, paradevQuota: async verified => { verified(); throw Error('timeout'); } })();
    expect(report.localHistoryAvailable).toBe(true);
  });

  test('merges the local host and CLI by account, listing each profile and token series once', async () => {
    mkdirSync(join(home, '.claude-work'));
    writeFileSync(join(home, '.claude-work', '.claude.json'), '{}');
    const primary: UsagePlan = {
      provider: 'claude', source: 'paradev', account: claude.account, label: 'Claude Code', active: true,
      status: 'ok', plan: 'Max', windows: [{ ...weekly, label: 'Weekly' }], capturedAt: null,
    };
    const work = { ...primary, active: false, status: 'stale' as const, label: 'Claude · work', account: 'work@example.test', windows: [] };
    const extra = { ...primary, provider: 'grok', label: 'Grok', account: null };
    const { read } = fixture(board, [claude, { ...claude, label: 'Other', account: 'other@example.test', active: false }], [primary, work, extra]);
    const report = await read();
    expect(report.plans.map(p => p.label)).toEqual(['Claude Code', 'Claude · work', 'Other', 'Codex', 'Grok', 'Ollama']);
    expect(report.plans[1]?.status).toBe('stale');
    expect(report.plans[0]!.windows.map(w => w.label)).toEqual(['Weekly', '5h session', 'Weekly · model']);
    expect(report.history).toHaveLength(2);
    const stale = await fixture(board, [], [{ ...primary, windows: [], status: 'unavailable' }, work]).read();
    expect(stale.plans.find(p => p.source === 'device' && p.provider === 'claude')).toMatchObject({ account: null, status: 'ok' });
    const anonymous = await fixture(board, [{ ...claude, account: null, active: false }], [primary]).read();
    expect(anonymous.plans.filter(p => p.provider === 'claude')).toMatchObject([
      { account: claude.account, windows: primary.windows }, { account: null, active: false },
      { source: 'profile', label: 'Claude · work', windows: [] },
    ]);
  });

  test('two logins can share an email, and an expired profile stays expired when another source works', async () => {
    const primary: UsagePlan = {
      provider: 'claude', source: 'paradev', account: claude.account, label: 'Claude Code', active: true,
      status: 'ok', plan: 'Max', windows: [{ ...weekly, label: 'Weekly', usedPercent: 45 }], capturedAt: null,
    };
    const personal = { ...primary, label: 'Claude · personal', active: false, windows: [], status: 'stale' as const };
    for (const profiles of [[primary, personal], [{ ...primary, status: 'expired' as const, windows: [] }], [{ ...primary, plan: 'Pro' }]]) {
      const { plans } = await fixture(board, [claude], profiles).read();
      expect(plans.slice(0, profiles.length)).toEqual(profiles);
      expect(plans[profiles.length]).toMatchObject({ label: 'Claude 1', status: 'ok', provider: 'claude' });
    }
    const single = await fixture(board, [claude], [primary]).read();
    expect(single.plans[0]!.windows.map(w => w.usedPercent)).toEqual([45, 29.4, 24]);
    const missing = { ...primary, windows: [], status: 'unavailable' as const };
    const other = { ...primary, active: false, account: 'other@example.test' };
    const fallback = await fixture(board, [], [missing, other]).read();
    expect(fallback.plans.find(p => p.provider === 'claude' && p.source === 'device')?.windows[0]?.usedPercent).toBe(14);
    expect((await fixture(board, [], []).read()).localHistoryAvailable).toBe(true);
    expect((await fixture(board, []).read()).localHistoryAvailable).toBe(false);
  });

  test('the same Antigravity bucket keeps its reported value even if the CLI has additional limits', async () => {
    const agy: UsagePlan = {
      provider: 'antigravity', source: 'paradev', label: 'Antigravity', account: null, plan: null,
      active: false, status: 'ok', capturedAt: null, windows: [{ ...weekly, label: 'Weekly · Gemini Models', id: 'gemini-weekly' }],
    };
    const report = await fixture(board, [{ ...claude, account: null, provider: 'gemini', plan: null, windows: [
      { ...weekly, label: '7d Gemini', id: 'gemini-weekly', usedPercent: 12 },
      { ...weekly, label: '7d Claude/GPT', id: '3p-weekly', usedPercent: 87 },
    ] }], [agy]).read();
    expect(report.plans.find(p => p.provider === 'antigravity')!.windows.map(w => w.usedPercent)).toEqual([14, 87]);
  });
  test('one read per concurrent request, fixed GET and quota command, all accounts with no double counting', async () => {
    const { read, exec, fetcher } = fixture(board, [
      { ...claude, detail: 'private text' },
      { ...claude, label: 'Claude 2', account: 'work@example.test', status: 'token_expired', active: false },
      { ...claude, provider: 'codex', label: 'Codex', plan: 'Pro', windows: [{ ...weekly, usedPercent: 7, label: '7d' }] },
      { ...claude, provider: 'gemini', label: 'Gemini', account: null, plan: null, active: false },
    ]);
    const [report, same] = await Promise.all([read(), read()]);
    expect(same).toEqual(report);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(base + '/api/usage', expect.objectContaining({ method: 'GET' }));
    expect(exec).toHaveBeenCalledExactlyOnceWith('/bin/cswap', ['rings', '--json'], expect.objectContaining({
      cwd: home, timeoutMs: expect.any(Number), maxBytes: expect.any(Number), env: { PATH: expect.any(String), HOME: home },
    }));
    expect(report.plans.map(p => p.provider)).toEqual(['claude', 'claude', 'codex', 'antigravity', 'ollama']);
    expect(report.plans[0]).toMatchObject({ active: true, account: claude.account, status: 'ok' });
    expect(report.plans[0]!.windows.map(w => w.label)).toEqual(['5h session', 'Weekly', 'Weekly · model']);
    expect(report.plans[1]).toMatchObject({ status: 'expired', windows: [] });
    expect(report.plans[2]!.windows).toEqual([{ label: 'Weekly', ...weekly, usedPercent: 7 }]);
    expect(report.history.map(h => h.days)).toEqual([[{ ...day, costUsd: null }], [{ ...day, costUsd: null }]]);
    expect(report.machine.totalBytes).toBeGreaterThan(0);
    expect(report.machine.cores).toBeGreaterThan(0);
    expect(JSON.stringify(report)).not.toContain('private text');
    await read();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test('an unconfigured cswap roster falls back to provider gauges and labels inactive profiles without inferring their usage', async () => {
    for (const name of ['.claude-personal', '.claude-work', '.claude-swap-backup']) mkdirSync(join(home, name));
    for (const name of ['.claude-personal', '.claude-work']) writeFileSync(join(home, name, '.claude.json'), 'not readable JSON');
    const { read } = fixture({ ...board, claude: { ...plan, planConflict: ['Max (machine A)', 'Pro (machine B)'] } }, [
      { ...claude, label: 'Claude', active: false, account: null, status: 'unavailable', plan: null, windows: [] },
    ]);
    const report = await read();
    const plans = report.plans.filter(p => p.provider === 'claude');
    expect(plans).toHaveLength(3);
    expect(plans[0]).toMatchObject({ account: null, status: 'ok', capturedAt: date, windows: [{ label: 'Weekly', ...weekly }] });
    expect(plans[0]!.plan).toContain('Pro');
    expect(plans[0]!.source).toBe('device');
    expect(plans.slice(1).every(p => !p.active && !p.windows.length && p.status === 'unavailable')).toBe(true);
    expect(report.history).toHaveLength(2);
  });

  test('an expired local login cannot hide other profiles or take credit for a device quota', async () => {
    mkdirSync(join(home, '.claude-work'));
    writeFileSync(join(home, '.claude-work', '.claude.json'), '{}');
    const { read } = fixture(board, [{ ...claude, status: 'token_expired' }]);
    const plans = (await read()).plans.filter(p => p.provider === 'claude');
    expect(plans).toMatchObject([
      { account: claude.account, status: 'expired', windows: [] },
      { source: 'device', account: null, windows: [{ label: 'Weekly', ...weekly }] },
      { source: 'profile', label: 'Claude · work', windows: [] },
    ]);
    const active = (await fixture(board, [claude]).read()).plans.filter(p => p.provider === 'claude');
    expect(active.map(p => p.label)).toEqual(['Claude 1', 'Claude · work']);
  });

  test('blocks legacy account migration and answers with aggregate data only in smoke mode', async () => {
    mkdirSync(join(home, '.claude-swap-backup'));
    writeFileSync(join(home, '.claude-swap-backup', 'sequence.json'), '{}');
    const { read, fetcher, exec } = fixture(board, [claude]);
    expect((await read()).plans).toHaveLength(3);
    expect(exec).not.toHaveBeenCalled();
    const smoke = await createUsageReader({ base, fetcher })();
    expect(smoke.plans).toHaveLength(3);
    expect(smoke.warnings).toEqual([]);
  });

  test('keeps valid limits when a sibling gauge is malformed or day buckets are duplicated', async () => {
    const { read } = fixture({
      ...board,
      claude: { ...plan, days: [day, day], official: { session: { ...weekly, usedPercent: 101 }, weekly } },
    }, []);
    const report = await read();
    expect(report.plans[0]).toMatchObject({ provider: 'claude', windows: [{ label: 'Weekly', ...weekly }] });
    expect(report.history.map(h => h.provider)).toEqual(['codex']);
    expect(report.warnings.length).toBeGreaterThan(0);
  });

  test('the API and CLI fail separately with no invented usage, passwords, stale reset or raw error text', async () => {
    const { read, fetcher, exec } = fixture({
      ...board,
      claude: { ...plan, official: { weekly: { ...weekly, resetsAt: '2001-01-02T00:00:00Z' } } },
      codex: { ...plan, days: [{ ...day, cacheRead: -5 }] },
      ollama: { state: 'down', plan: null },
      errors: { codex: 'private text' },
    }, [claude, { ...claude, windows: [{ label: '7d', ...weekly, usedPercent: -5 }] }]);
    fetcher.mockRejectedValueOnce(new Error('private text'));
    const offline = await read();
    expect(offline.plans).toHaveLength(1);
    expect(offline.history).toEqual([]);
    expect(offline.warnings.length).toBeGreaterThan(0);
    expect(JSON.stringify(offline)).not.toContain('private text');
    exec.mockRejectedValueOnce(new Error('private text'));
    const partial = await read();
    expect(partial.history.map(h => h.provider)).toEqual(['claude']);
    expect(partial.plans.find(p => p.provider === 'claude')?.windows).toEqual([]);
    expect(partial.plans.find(p => p.provider === 'ollama')).toMatchObject({ status: 'offline', windows: [] });
    expect(partial.warnings.length).toBeGreaterThan(0);
    expect(JSON.stringify(partial)).not.toContain('private text');
  });
});
