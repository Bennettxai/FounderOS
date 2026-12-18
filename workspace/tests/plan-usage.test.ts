import { describe, expect, test } from 'vitest';
import type { LocalHistory, UsageDay, UsagePlan } from '../src/shared/usage';
import { countdown, planRings, tokenTotals, localTotals, localDay, historyByReport, chartTicks, chartCurve } from '../src/renderer/shell/plan-usage';

const now = Date.parse('2026-12-13T11:00:00Z');
const weekly = { label: 'Weekly', usedPercent: 14, resetsAt: '2026-12-17T20:00:00Z' };
const claude: UsagePlan = {
  provider: 'claude', label: 'Claude Code', account: 'person@example.test', active: true,
  plan: 'Max', status: 'ok', capturedAt: null,
  windows: [weekly, { ...weekly, label: 'Weekly · model', usedPercent: 24 }],
};
const day: UsageDay = { day: '2026-12-13', in: 110, out: 12, cacheRead: 100, cacheWrite: 0, costUsd: null };

describe('plan usage', () => {
  test('the sidebar shows the tightest live limit of the active account per provider', () => {
    const alternate = { ...claude, active: false, windows: [{ ...weekly, usedPercent: 99 }] };
    const codex = { ...claude, provider: 'codex', windows: [{ ...weekly, usedPercent: 0 }] };
    const rings = planRings([alternate, claude, codex, { ...claude, provider: 'ollama', windows: [] }], now);
    expect(rings.map(r => [r.plan.provider, r.window.label, r.window.usedPercent]))
      .toEqual([['claude', 'Weekly · model', 24], ['codex', 'Weekly', 0]]);
  });

  test('never shows an expired or missing reading as zero', () => {
    expect(planRings([{ ...claude, active: false }, { ...claude, windows: [] }], now)).toEqual([]);
    expect(planRings([{ ...claude, status: 'expired' }], now)).toEqual([]);
    expect(planRings([claude], Date.parse(weekly.resetsAt))).toEqual([]);
    expect(countdown(null, now)).toBeNull();
    expect(countdown(weekly.resetsAt, now)).toBe('4d 9h');
    expect(countdown('2026-12-13T11:42:00Z', now)).toBe('42m');
    expect(countdown('2026-12-13T11:30:00Z', now + 1800000)).toBeNull();
  });
  test('only an explicitly marked device quota can stand in for a missing default', () => {
    const alternate = { ...claude, active: false };
    const device = { ...alternate, account: null, source: 'device' as const };
    const rings = planRings([alternate, { ...claude, windows: [] }, device], now);
    expect(rings.map(r => r.plan.source)).toEqual(['device']);
  });
  test('this Mac has separate local cost and token series, preserving zero days and per-agent totals', () => {
    const buckets: LocalHistory['buckets'] = [
      { day: '2026-12-01', agents: { codex: { tokens: 10, usd: 1 }, claude: { tokens: 40, usd: 0.5 } } },
      { day: '2026-12-02', agents: {} },
      { day: '2026-12-03', agents: { claude: { tokens: 20, usd: 1 } } },
    ];
    const costs = localTotals(buckets, 'usd');
    expect(costs.processed).toEqual(2.5);
    expect(costs.providers).toEqual([{ provider: 'claude', processed: 1.5 }, { provider: 'codex', processed: 1 }]);
    expect(costs.days[1]?.values).toEqual([0, 0]);
    const tokens = localTotals(buckets, 'tokens');
    expect(tokens.processed).toEqual(70);
    expect(tokens.days[0]?.values).toEqual([40, 10]);
    expect(localDay(buckets, '2026-12-01')).toMatchObject({ tokens: 50, usd: 1.5 });
    expect(localDay(buckets, '2026-12-02')).toMatchObject({ tokens: 0, usd: 0 });
    expect(localDay(buckets, '2026-11-30')).toBeUndefined();
    expect(localDay(buckets, null)).toBeUndefined();
  });

  test('local scans survive panel remounts but refresh on a new report and stay separate by range', async () => {
    const reads: number[] = [];
    const load = historyByReport(async days => {
      reads.push(days);
      return null;
    });
    await Promise.all([load(7, 'first'), load(7, 'first')]);
    await load(30, 'first');
    await load(7, 'first');
    await load(7, 'refreshed');
    expect(reads).toEqual([7, 30, 7]);
  });

  test('the activity chart uses legible grid intervals and pins each point to its day', () => {
    expect(chartTicks(1494, true)).toEqual([1500, 1000, 500, 0]);
    expect(chartTicks(0.015, true)).toEqual([0.03, 0.02, 0.01, 0]);
    expect(chartTicks(0, false)).toEqual([3, 2, 1, 0]);
    const curve = chartCurve([0, 100, 50, 0], 100);
    expect(curve).toMatch(/^M0.5,100 C.* 1.5,0 C.* 2.5,50 C.* 3.5,100$/);
    expect(curve).not.toMatch(/NaN|Infinity|,-/);
  });

  test('cache hits already counted by Codex stay out of fresh input, Claude reports hits separately', () => {
    const totals = tokenTotals([
      { provider: 'codex', days: [day] },
      { provider: 'claude', days: [{ ...day, in: 10, cacheWrite: 8 }] },
    ]);
    expect(totals).toMatchObject({ processed: 252, input: 20, cached: 200, written: 8, output: 24, cost: null });
    expect(totals.providers.map(p => p.processed)).toEqual([122, 130]);
    expect(totals.days).toEqual([{ day: day.day, values: [122, 130] }]);
  });

  test('daily breakdowns join by date even if a provider skips a day, and never sum partial costs', () => {
    const past = { ...day, day: '2026-12-12', costUsd: 0.25 };
    const line = { provider: 'codex', days: [past] };
    expect(tokenTotals([line]).cost).toBe(0.25);
    const totals = tokenTotals([line, { provider: 'claude', days: [day] }]);
    expect(totals.cost).toBeNull();
    expect(totals.days).toEqual([{ day: past.day, values: [122, null] }, { day: day.day, values: [null, 222] }]);
    expect(tokenTotals([]).days).toEqual([]);
    expect(tokenTotals([]).cost).toBeNull();
  });
});
