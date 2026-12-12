import type { BudgetStatus, Billing, Breakdown, Credits, Dim, EventPage, InvoicePage, LLM, Money, Period, Series, Summary } from './api';

/**
 * ?sample=1 (SPEC §6.7): invented figures for the demo, behind the sample
 * badge. They never reach the API and nothing is written.
 */
const m = (cents: number | null, unknown = 0): Money => ({ cents, known_cents: cents ?? 0, unknown_count: unknown, credits: null });

export function samplePeriod(kind: Period['kind'] = 'month'): Period {
  return { kind, at: '2026-11-15', start: '2026-11-01T00:00:00Z', end: '2026-12-01T00:00:00Z', tz: 'UTC', label: kind === 'month' ? 'November 2026' : kind === 'week' ? '9 to 15 November 2026' : 'Sunday 15 November 2026' };
}

const budget: BudgetStatus = {
  id: 'sample-budget',
  scope_kind: 'module',
  scope_id: 'studio',
  label: 'Studio budget',
  cap_cents: 5000,
  alert_pct: 80,
  hard_stop: true,
  period_start: '2026-11-01',
  spent: m(4120),
  held_cents: 120,
  pct: 82.4,
  level: 'alert',
  last_alert_at: '2026-11-14T09:00:00Z',
  calibration: { key: 'compute:miosa_sandbox:small:hour', ratio: 1.12, samples: 9 },
};

export const SAMPLE = {
  summary: (kind: Period['kind']): Summary => ({
    period: samplePeriod(kind),
    scope: 'workspace',
    total: m(9340, 2),
    previous: m(7710),
    by_kind: [
      { kind: 'compute', label: 'Compute', ...m(5610), quantity: 48, unit: 'hour' },
      { kind: 'llm', label: 'Models', ...m(3200, 2), quantity: null, unit: null },
      { kind: 'apify', label: 'Apify', ...m(530), quantity: 12, unit: 'item' },
    ],
    budgets_at_risk: [budget],
  }),
  breakdown: (kind: Period['kind'], by: Dim): Breakdown => ({
    period: samplePeriod(kind),
    scope: 'workspace',
    by,
    bucket: kind === 'day' ? 'hour' : 'day',
    total: m(9340, 2),
    rows: [
      { key: 'sample-a', label: by === 'kind' ? 'Compute' : 'Editor', deleted: false, ...m(5610), share_pct: 60.06, quantity: null, unit: null, daily: [120, 340, null, 410, 380, 290, 510] },
      { key: 'sample-b', label: by === 'kind' ? 'Models' : 'Researcher', deleted: false, ...m(3200, 2), share_pct: 34.26, quantity: null, unit: null, daily: [90, 100, 140, 80, 60, 120, 110] },
      { key: null, label: 'Not attributed', deleted: false, ...m(530), share_pct: 5.67, quantity: null, unit: null, daily: [10, 20, 30, 0, 40, 10, 20] },
    ],
  }),
  series: (kind: Period['kind']): Series => ({
    period: samplePeriod(kind),
    scope: 'workspace',
    by: 'kind',
    bucket: 'day',
    keys: [
      { key: 'compute', label: 'Compute' },
      { key: 'llm', label: 'Models' },
    ],
    buckets: Array.from({ length: 7 }, (_, i) => ({ start: `2026-11-${String(9 + i).padStart(2, '0')}T00:00:00Z`, values: { compute: 300 + i * 40, llm: i === 3 ? null : 120 + i * 10 } })),
  }),
  events: (): EventPage => ({
    items: [
      {
        id: 'sample-ev-1', at: '2026-11-15T10:00:00Z', kind: 'compute', quantity: 1, unit: 'hour', cost_cents: 8, credits: 8, agent_id: null, computer_id: null, module: 'studio',
        user_id: null, job_id: null, provider: 'miosa', provider_ref: 'session:sample:1', model: null, tokens_in: null, tokens_out: null, tokens_cached: null,
        labels: { agent: null, computer: 'Render box', person: null, module: 'Studio' }, source_href: null,
      },
    ],
    next_cursor: null,
  }),
  llm: (kind: Period['kind']): LLM => ({
    period: samplePeriod(kind),
    scope: 'workspace',
    by: 'model',
    bucket: 'day',
    total: m(3200, 2),
    rows: [
      { key: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5', calls: 412, tokens_in: 1_200_000, tokens_out: 180_000, tokens_cached: 400_000, cents: 2900, known_cents: 2900, unknown_count: 0, share_pct: 90.6 },
      { key: 'local-model', label: 'local-model', calls: 2, tokens_in: 4000, tokens_out: 900, tokens_cached: null, cents: null, known_cents: 0, unknown_count: 2, share_pct: 0 },
    ],
    unpriced_models: ['local-model'],
    buckets: Array.from({ length: 7 }, (_, i) => ({ start: `2026-11-${String(9 + i).padStart(2, '0')}T00:00:00Z`, tokens_in: 150_000 + i * 1000, tokens_out: 20_000, tokens_cached: 50_000 })),
    note: "Studio workers use a Claude subscription. Their tokens aren't counted here.",
  }),
  budgets: (): BudgetStatus[] => [budget],
  credits: (): Credits => ({
    state: 'live',
    balance_credits: 99310,
    approx_cents: 99310,
    expires_at: null,
    period: { start: '2026-11-01T00:00:00Z', end: '2026-11-30T23:59:59Z', compute_credits: 1200, ai_credits: 300, total_credits: 1500 },
    hours_left: 412,
    burn_cents_per_hour: 241,
    by_computer: [{ computer_id: 'sample-c', label: 'Render box', deleted: false, credits: 640 }],
    unmapped_credits: null,
    cents_per_credit: 1,
    cents_per_credit_source: '1 credit = 1 cent (read 2026-10-25)',
    polled_at: '2026-11-15T11:57:00Z',
    stale: false,
    shared: true,
    error: null,
    setup: null,
  }),
  billing: (): Billing => ({
    state: 'live',
    livemode: false,
    test_mode: true,
    plan: 'pro',
    price: { plan: 'pro', label: 'Pro', amount: 4900, currency: 'usd', interval: 'month' },
    status: 'active',
    current_period_end: '2026-12-15T00:00:00Z',
    cancel_at_period_end: false,
    has_customer: true,
    synced_at: '2026-11-15T11:58:00Z',
    sync_error: null,
    plans: [],
    setup: null,
  }),
  invoices: (): InvoicePage => ({
    items: [{ id: 'in_sample', number: 'FOS-0001', status: 'paid', amount_due: 4900, amount_paid: 4900, currency: 'usd', created_at: '2026-11-15T00:00:00Z', hosted_invoice_url: null, invoice_pdf: null }],
    next_cursor: null,
  }),
};
