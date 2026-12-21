import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import type { LocalHistory, UsagePlan } from '../src/shared/usage';
import { PlanCards } from '../src/renderer/shell/UsageCenter';
import { COLORS, HistoryPanel, TokenActivity } from '../src/renderer/shell/UsageChart';

vi.mock('../src/renderer/api', () => ({ founderos: {} }));

const plan: UsagePlan = {
  label: 'Claude Code', account: 'private@example.test', provider: 'claude', plan: 'Max',
  active: true, status: 'ok', windows: [{ label: 'Weekly', usedPercent: 12, resetsAt: null }],
  capturedAt: null,
};
const plans: UsagePlan[] = [
  plan, { ...plan, active: false, label: 'Claude · private@example.test', status: 'unavailable', windows: [] },
  { ...plan, label: 'Antigravity', provider: 'antigravity', status: 'expired', windows: [] },
];

describe('the desktop usage view', () => {
  test('the chart uses the blue palette and preserves usage warning thresholds', () => {
    expect(COLORS.antigravity).toBe('var(--dashboard-blue)');
    expect(COLORS.agy).toBe(COLORS.antigravity);
    expect(COLORS.omp).toBe('var(--dashboard-reply)');
    const windows = [12, 75, 90].map(usedPercent => ({ label: String(usedPercent), usedPercent, resetsAt: null }));
    const html = renderToStaticMarkup(createElement(PlanCards, { plans: [{ ...plan, windows }], showEmails: false, now: 0 }));
    for (const token of ['dashboard-blue', 'g-warn', 'g-err']) expect(html).toContain(`background:var(--${token})`);
  });
  test('account cards distinguish the live CLI login, default account, and source times', () => {
    const capturedAt = '2026-12-12T06:00:00.000Z';
    const html = renderToStaticMarkup(createElement(PlanCards, { plans: [
      { ...plan, source: 'paradev' }, { ...plan, source: 'paradev', active: false, loginActive: true },
      { ...plan, capturedAt },
    ], now: Date.now(), showEmails: false }));
    expect(html).toContain('Default');
    expect(html.match(/>Active</g)).toHaveLength(2);
    expect(html).toContain(capturedAt);
    expect(html).toContain('Time unavailable');
  });
  test('Antigravity uses its own logo in the shared quota and plan icon', () => {
    const card = renderToStaticMarkup(createElement(PlanCards, {
      plans: [{ ...plan, label: 'Antigravity', provider: 'antigravity' }], showEmails: false, now: Date.now(),
    }));
    const logo = decodeURIComponent(card.match(/<img [^>]*src="([^"]+)"/)?.[1] ?? '');
    expect(logo).toMatch(/#4285F4.*#34A853.*#FBBC04.*#EA4335/);
    expect(logo).toContain('M392.71,390.14');
  });
  test('keeps email addresses out of markup until revealed, with explicit states for missing quotas', () => {
    const cards = (showEmails: boolean) => renderToStaticMarkup(createElement(PlanCards, { plans, showEmails, now: Date.now() }));
    const safe = cards(false);
    expect(safe).not.toContain('private@example.test');
    expect(safe).toContain('12%');
    expect(safe).toContain('Weekly');
    expect(safe).toContain('Quota unavailable');
    expect(safe).toContain('Sign-in expired');
    expect(cards(true)).toContain('private@example.test');
  });
  test('a cross-device quota does not look like a combined account limit', () => {
    const cards = renderToStaticMarkup(createElement(PlanCards, { plans: [
      { ...plan, account: null, active: false, source: 'device', plan: 'Max 20x / Max 5x' },
    ], showEmails: false, now: Date.now() }));
    expect(cards).toContain('Latest device reading');
    expect(cards).toContain('Account unknown');
  });
  test('does not represent missing history or pricing as zero', () => {
    const empty = renderToStaticMarkup(createElement(TokenActivity, { history: [] }));
    expect(empty).toContain('Token history unavailable');
    expect(empty).not.toContain('$0');
  });
  test('all-device tokens cannot be formatted as dollars, and a real sub-cent estimate is positive', () => {
    const day = { day: '2026-12-01', in: 2, out: 1, cacheRead: 0, cacheWrite: 0, costUsd: null };
    const remote = renderToStaticMarkup(createElement(TokenActivity, {
      history: [{ provider: 'claude', days: [day] }], cost: true,
    }));
    expect(remote).toContain('3 processed tokens');
    expect(remote).not.toContain('$');
    const local: LocalHistory = {
      days: 7, buckets: [{ day: day.day, agents: { claude: { tokens: 3, usd: 0.001 } } }],
      totals: { uncachedInput: 2, cachedInput: 0, cacheWrite: 0, output: 1, cacheSavingsUsd: 0, approximate: false },
    };
    const tiny = renderToStaticMarkup(createElement(TokenActivity, { history: [], local, cost: true }));
    expect(tiny).toContain('&lt;$0.01');
    expect(tiny).not.toContain('$0.00 API cost estimate');
  });
  test('only offers ranges and API estimates for the machine that can report them', () => {
    const html = (localAvailable: boolean) => renderToStaticMarkup(createElement(HistoryPanel, {
      history: [], localAvailable, fetchedAt: 'now',
    }));
    expect(html(true)).toContain('Reading local history');
    for (const label of ['This Mac', 'All devices', 'Cost', 'Tokens', '7d', '30d', '90d']) expect(html(true)).toContain(label);
    const unavailable = html(false);
    expect(unavailable).toContain('Device-local dates');
    expect(unavailable).not.toContain('90d');
    expect(unavailable).toContain('Token history unavailable');
  });
  test('local cost and token charts keep their own date range, pricing and cache savings', () => {
    const local: LocalHistory = {
      days: 30, buckets: Array.from({ length: 30 }, (_, i) => ({
        day: '2026-11-' + String(i + 1).padStart(2, '0'), agents: { codex: { tokens: 140, usd: 1.5 } },
      })),
      totals: { cachedInput: 3900, uncachedInput: 300, cacheWrite: 0, output: 0, cacheSavingsUsd: 27, approximate: true },
    };
    const html = (cost: boolean) => renderToStaticMarkup(createElement(TokenActivity, { local, cost, history: [] }));
    const priced = html(true);
    expect(priced).toContain('API cost estimate');
    expect(priced).toContain('$45.00');
    expect(priced).toContain('Cache savings');
    expect(priced).toContain('$27.00');
    expect(priced).toContain('Nov 1 to Nov 30');
    expect(priced.match(/data-usage-day=/g)).toHaveLength(30);
    expect(priced).toContain('data-usage-series="codex"');
    expect(html(false)).toContain('4.2K');
    expect(html(false)).not.toContain('$45.00');
  });

  test('shows local API estimates, shares, cache reads and top contributors without claiming a bill', () => {
    const local: LocalHistory = {
      days: 7, buckets: Array.from({ length: 7 }, (_, i) => ({
        day: '2026-12-0' + (i + 1), agents: { claude: { tokens: 1000, usd: 10 }, codex: { tokens: 500, usd: 2.5 } },
      })),
      totals: { tokens: 10500, usd: 87.5, cachedInput: 8400, uncachedInput: 1000, cacheWrite: 600,
        output: 500, cacheSavingsUsd: 218.75, approximate: true },
      models: [
        { agent: 'claude', model: 'claude-opus', tokens: 7000, usd: 70, approximate: false },
        { agent: 'codex', model: 'gpt-test', tokens: 3500, usd: 17.5, approximate: true },
      ],
      projects: Array.from({ length: 50 }, (_, i) => ({ project: 'Workspace ' + (i + 1), tokens: 200, usd: 1 })),
    };
    const html = renderToStaticMarkup(createElement(TokenActivity, { local, cost: true, history: [] }));
    for (const label of ['Dec 1 to Dec 7', 'API cost estimate', 'full API rate', '$87.50', 'Claude Code', '$70.00', '80%',
      'Processed tokens', '10.5K', 'Cached input', '84%', 'Uncached input', 'Cache writes', 'Output', '2.5x',
      'Model', 'Cost', 'Share', 'Tokens', 'claude-opus', 'gpt-test', '~$17.50', 'Total', '~$87.50', 'All 50']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('Cost to you');
    expect(html).toContain('data-provider="codex"');
    expect(html.match(/data-usage-series=/g)).toHaveLength(2);
    expect(html.match(/data-usage-day=/g)).toHaveLength(7);
    expect(html.match(/data-usage-workspace=/g)).toHaveLength(7);
    expect(html).toContain('Workspace 7');
    expect(html).not.toContain('Workspace 8');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toMatch(/NaN|Infinity/);
  });

  test('shows an honest empty period and no unsupported cost or share for zero totals', () => {
    const local: LocalHistory = {
      days: 7, buckets: Array.from({ length: 7 }, (_, i) => ({ day: '2026-12-0' + (i + 1), agents: {} })),
      totals: { cachedInput: 0, uncachedInput: 0, cacheWrite: 0, output: 0, cacheSavingsUsd: 0, approximate: false },
    };
    const empty = renderToStaticMarkup(createElement(TokenActivity, { history: [], local, cost: true }));
    expect(empty).toContain('No recorded usage');
    expect(empty).not.toMatch(/\$0|100%|NaN|Infinity/);
    local.buckets[0]!.agents.claude = { tokens: 1, usd: 0 };
    local.totals.output = 1;
    const unpriced = renderToStaticMarkup(createElement(TokenActivity, { history: [], local, cost: true }));
    expect(unpriced).not.toMatch(/NaN|Infinity|0\.0x/);
    expect(unpriced).toContain('No model breakdown available');
    expect(unpriced).toContain('No workspace breakdown available');
  });
  test('stale accounts keep their own identity and explain when their limits refresh', () => {
    const html = renderToStaticMarkup(createElement(PlanCards, { plans: [
      { ...plan, source: 'paradev', status: 'stale', windows: [] },
      { ...plan, source: 'paradev', status: 'signed_out', windows: [] },
    ], showEmails: false, now: Date.now() }));
    expect(html).toContain('Refreshes when Claude Code next runs');
    expect(html).toContain('Signed out');
    expect(html).not.toContain('private@example.test');
  });
});
