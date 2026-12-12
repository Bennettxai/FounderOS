import type { Route } from '@playwright/test';
import type { components } from '../../../src/api/schema';

/**
 * The e2e stand-in for W04's burn routes (docs/founderos/openapi/usage.yaml,
 * /usage/burn*), mounted by the usage mock. Deterministic: a year built from
 * a fixed seed, so screenshots and tests see the same grid. States:
 * - `ready`: about 280 active days on two machines, Claude Code and Codex;
 * - `empty`: machines reported (sources found) but nothing burned yet;
 * - `not_configured`: no machine has read, pushed or been imported (a fresh
 *   install; the default).
 */
type S = components['schemas'];

export type BurnMockOptions = {
  state?: 'ready' | 'empty' | 'not_configured';
  /** Official gauges (Codex rate_limits): none by default, as GladOS's capture. */
  limits?: boolean;
  /** false: a server without Compute's machine registry, so no reporter
   * tokens. The usage_reporter role is always there since CR11 (default). */
  reporters?: boolean;
  /** The year read fails. */
  yearError?: boolean;
  /** "today" for the grid (default 2026-11-25). */
  today?: string;
};

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const utc = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const BURN_TODAY = '2026-11-25';

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

/** The deterministic daily burn behind every view. */
export function burnDays(today = BURN_TODAY): { day: string; claude: number; codex: number }[] {
  const end = utc(today);
  const r = rng(7);
  const out: { day: string; claude: number; codex: number }[] = [];
  for (let t = end - 370 * DAY; t <= end; t += DAY) {
    const wd = new Date(t).getUTCDay();
    const x = r();
    const weekend = wd === 0 || wd === 6;
    if (x < (weekend ? 0.55 : 0.12)) {
      out.push({ day: iso(t), claude: 0, codex: 0 });
      continue;
    }
    const base = Math.round((weekend ? 0.4 : 1) * (0.2 + x * x * 3) * 4_000_000);
    out.push({
      day: iso(t),
      claude: base,
      codex: Math.round(base * 0.07 * r()),
    });
  }
  return out;
}

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

export function burnYear(o: BurnMockOptions = {}): S['BurnYear'] {
  const today = o.today ?? BURN_TODAY;
  const t = utc(today);
  const mondayIdx = (new Date(t).getUTCDay() + 6) % 7;
  const start = iso(t - (mondayIdx + 52 * 7) * DAY);
  const state = o.state ?? 'not_configured';
  const by = new Map(state === 'ready' ? burnDays(today).map((d) => [d.day, d.claude + d.codex]) : []);
  const coveredFrom = state === 'not_configured' ? null : state === 'empty' ? iso(t - 6 * DAY) : start;
  const active = [...by.entries()]
    .filter(([d, b]) => b > 0 && d >= start)
    .map(([, b]) => b)
    .sort((a, b) => a - b);
  const th: [number, number, number] = [quantile(active, 0.25), quantile(active, 0.5), quantile(active, 0.75)];
  const level = (b: number) => (b <= 0 ? 0 : b <= th[0] ? 1 : b <= th[1] ? 2 : b <= th[2] ? 3 : 4);
  const days: S['BurnYearDay'][] = [];
  let total = 0;
  let longest = 0;
  let run = 0;
  let busiest: { day: string; burn: number } | null = null;
  for (let d = start; d <= today; d = iso(utc(d) + DAY)) {
    const recorded = coveredFrom !== null && d >= coveredFrom;
    const b = by.get(d) ?? 0;
    if (recorded) total += b;
    days.push(recorded ? { day: d, burn: b, level: level(b) } : { day: d, burn: null, level: null });
    run = recorded && b > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
    if (b > 0 && (!busiest || b > busiest.burn)) busiest = { day: d, burn: b };
  }
  let streak = 0;
  for (let d = (by.get(today) ?? 0) > 0 ? today : iso(t - DAY); (by.get(d) ?? 0) > 0; d = iso(utc(d) - DAY)) streak++;
  const machines = state === 'not_configured' ? 0 : 2;
  return {
    end: today,
    start,
    week_start: 'monday',
    days,
    thresholds: active.length ? th : null,
    stats: {
      last_year_tokens: coveredFrom ? total : null,
      active_days: active.length,
      current_streak: streak,
      longest_streak: longest,
      busiest,
    },
    machines,
    plans: state === 'not_configured' ? [] : ['claude', 'codex'],
    read_at: state === 'not_configured' ? null : new Date(Date.now() - 120_000).toISOString(),
    state: state === 'ready' ? 'ready' : state,
    footnote: machines ? 'Claude Code and Codex on 2 machines. Input, output and cache writes.' : 'No machine has reported yet. Input, output and cache writes.',
  };
}

const LANES: [S['BurnLane'], string, number][] = [
  ['board', 'Agent board', 0.22],
  ['sessions', 'My sessions', 0.42],
  ['terminal', 'Terminal', 0.24],
  ['automation', 'Crons and headless', 0.12],
];

export function burnSummary(window: '7d' | '30d', o: BurnMockOptions = {}): S['BurnSummary'] {
  const today = o.today ?? BURN_TODAY;
  const n = window === '30d' ? 30 : 7;
  const state = o.state ?? 'not_configured';
  const all = new Map(burnDays(today).map((d) => [d.day, d]));
  const span = Array.from({ length: n }, (_, i) => iso(utc(today) - (n - 1 - i) * DAY));
  const live = state !== 'not_configured';
  const get = (d: string) => (state === 'ready' ? all.get(d) : undefined);
  const claude = span.map((d) => get(d)?.claude ?? 0);
  const codex = span.map((d) => get(d)?.codex ?? 0);
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const total = sum(claude) + sum(codex);
  const limits: S['BurnSummary']['limits'] = o.limits
    ? [
        {
          machine: 'studio-mbp',
          plan: 'codex',
          window: 'session',
          used_pct: 37.5,
          window_minutes: 300,
          resets_at: new Date(Date.now() + 3 * 3_600_000).toISOString(),
        },
        {
          machine: 'studio-mbp',
          plan: 'codex',
          window: 'weekly',
          used_pct: 62,
          window_minutes: 10080,
          resets_at: new Date(Date.now() + 4 * DAY).toISOString(),
        },
      ]
    : [];
  return {
    window,
    from: span[0]!,
    to: today,
    total: live ? total : null,
    today: live ? claude[n - 1]! + codex[n - 1]! : null,
    series: span.map((d, i) => ({
      day: d,
      burn: live ? claude[i]! + codex[i]! : null,
    })),
    by_plan_daily: span.map((d, i) => ({
      day: d,
      claude: live ? claude[i]! : null,
      codex: live ? codex[i]! : null,
    })),
    by_lane: live
      ? LANES.map(([lane, label, share]) => ({
          lane,
          label,
          burn: Math.round(sum(claude) * share) + (lane === 'terminal' ? sum(codex) : 0),
        }))
      : [],
    by_model:
      state === 'ready'
        ? [
            {
              plan: 'claude',
              model: 'claude-opus-4-5',
              burn: Math.round(sum(claude) * 0.73),
              share_pct: 70.1,
            },
            {
              plan: 'claude',
              model: 'claude-sonnet-4-5',
              burn: Math.round(sum(claude) * 0.27),
              share_pct: 25.9,
            },
            { plan: 'codex', model: 'codex', burn: sum(codex), share_pct: 4 },
          ]
        : [],
    limits,
    plans: [
      {
        plan: 'claude',
        label: 'Claude Code',
        reported: live,
        burn: live ? sum(claude) : null,
        today: live ? claude[n - 1]! : null,
        machines: live ? 2 : 0,
        sparkline: live ? claude : span.map(() => null),
      },
      {
        plan: 'codex',
        label: 'Codex',
        reported: live,
        burn: live ? sum(codex) : null,
        today: live ? codex[n - 1]! : null,
        machines: live ? 1 : 0,
        sparkline: live ? codex : span.map(() => null),
      },
    ],
    machines: live ? 2 : 0,
    top_machine: state === 'ready' ? 'studio-mbp' : null,
    read_at: live ? new Date(Date.now() - 120_000).toISOString() : null,
    state: state === 'ready' ? (total ? 'ready' : 'empty') : state,
  };
}

function rawRows(o: BurnMockOptions): S['BurnRow'][] {
  if (o.state !== 'ready') return [];
  return burnDays(o.today)
    .slice(-35)
    .reverse()
    .flatMap((d) => [
      {
        machine: 'studio-mbp',
        source: 'local' as const,
        plan: 'claude' as const,
        day: d.day,
        model: 'claude-opus-4-5',
        lane: 'sessions' as const,
        input: Math.round(d.claude * 0.08),
        output: Math.round(d.claude * 0.12),
        cache_write: d.claude - Math.round(d.claude * 0.08) - Math.round(d.claude * 0.12),
        cache_read: d.claude * 6,
        burn: d.claude,
      },
      {
        machine: 'mac-mini',
        source: 'push' as const,
        plan: 'codex' as const,
        day: d.day,
        model: 'codex',
        lane: 'terminal' as const,
        input: Math.round(d.codex * 0.85),
        output: d.codex - Math.round(d.codex * 0.85),
        cache_write: 0,
        cache_read: null,
        burn: d.codex,
      },
    ]);
}

function sources(o: BurnMockOptions, reporters: S['BurnReporter'][]): S['BurnSources'] {
  const live = (o.state ?? 'not_configured') !== 'not_configured';
  return {
    local: live
      ? {
          enabled: true,
          reason: '',
          claude: 'found',
          codex: 'found',
          claude_files: 184,
          codex_files: 23,
          read_at: new Date(Date.now() - 120_000).toISOString(),
          last_line_understood: o.today ?? BURN_TODAY,
          unknown_lines: 2,
        }
      : {
          enabled: true,
          reason: '',
          claude: 'not_found',
          codex: 'not_found',
          claude_files: 0,
          codex_files: 0,
          read_at: new Date().toISOString(),
          last_line_understood: null,
          unknown_lines: 0,
        },
    machines: live
      ? [
          {
            id: '00000000-0000-4000-8000-0000000000b1',
            name: 'studio-mbp',
            source: 'local',
            sources: { claude: true, codex: true },
            covered_from: '2025-11-24',
            last_read_at: new Date(Date.now() - 120_000).toISOString(),
            stale: false,
            last_error: null,
          },
          {
            id: '00000000-0000-4000-8000-0000000000b2',
            name: 'mac-mini',
            source: 'push',
            sources: { claude: false, codex: true },
            covered_from: '2026-02-01',
            last_read_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
            stale: true,
            last_error: null,
          },
        ]
      : [],
    reporters,
    reporters_state: o.reporters !== false ? 'ready' : 'not_configured',
    reporters_note: o.reporters !== false ? '' : 'The machine registry is not set up.',
  };
}

/** Handles /api/v1/fos/usage/burn*; false when the path isn't burn's. */
export function burnRoutes(
  o: BurnMockOptions,
  json: (route: Route, body: unknown, status?: number) => Promise<void>,
  fail: (route: Route, status: number, code: string, message: string) => Promise<void>,
) {
  const reporters: S['BurnReporter'][] = [];
  return async (route: Route, method: string, path: string, url: URL, body: Record<string, unknown>): Promise<boolean> => {
    const P = '/api/v1/fos/usage/burn';
    if (path !== P && !path.startsWith(`${P}/`)) return false;
    if (method === 'GET' && path === P) {
      const w = url.searchParams.get('window') === '30d' ? '30d' : '7d';
      await json(route, burnSummary(w, o));
      return true;
    }
    if (method === 'GET' && path === `${P}/year`) {
      if (o.yearError) await fail(route, 500, 'internal', 'The year could not be read.');
      else await json(route, burnYear(o));
      return true;
    }
    if (method === 'GET' && path === `${P}/raw`) {
      await json(route, { rows: rawRows(o) });
      return true;
    }
    if (method === 'GET' && path === `${P}/sources`) {
      await json(route, sources(o, reporters));
      return true;
    }
    if (path === `${P}/reporters`) {
      if (o.reporters === false) {
        await fail(route, 503, 'not_configured', sources(o, reporters).reporters_note);
        return true;
      }
      if (method === 'GET') {
        await json(route, { items: reporters });
        return true;
      }
      if (method === 'POST') {
        const r: S['BurnReporter'] = {
          id: `00000000-0000-4000-8000-00000000c${String(reporters.length).padStart(3, '0')}`,
          name: String(body.name ?? 'mac'),
          role: 'usage_reporter',
          created_at: new Date().toISOString(),
          last_push_at: null,
          stale: true,
        };
        reporters.push(r);
        await json(
          route,
          {
            reporter: r,
            token: `fosw_e2e_${reporters.length}_0123456789abcdef`,
          },
          201,
        );
        return true;
      }
    }
    const m = /^\/api\/v1\/fos\/usage\/burn\/reporters\/([^/]+)$/.exec(path);
    if (m && method === 'DELETE') {
      const i = reporters.findIndex((r) => r.id === m[1]);
      if (i < 0) await fail(route, 404, 'not_found', 'Not found.');
      else {
        reporters.splice(i, 1);
        await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
            'access-control-allow-credentials': 'true',
          },
        });
      }
      return true;
    }
    return false;
  };
}
