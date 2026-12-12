import { z } from 'zod';
import type { FunnelStage } from '@/components/ui/funnel-step';

/**
 * M04 Funnel, pure parts (spec/modules/M04-funnel.md §3): the tabs, the typed
 * search params with their defaults, and the wording every view shares.
 * Nothing here fetches.
 */
export const FUNNEL_TABS = [
  { id: 'overview', label: 'Overview', href: '/funnel' },
  { id: 'attribution', label: 'Attribution', href: '/funnel/attribution' },
  { id: 'journeys', label: 'Journeys', href: '/funnel/journeys' },
  { id: 'archive', label: 'Archive', href: '/funnel/archive' },
  { id: 'lead-magnets', label: 'Lead magnets', href: '/funnel/lead-magnets' },
] as const;
export type FunnelTab = (typeof FUNNEL_TABS)[number]['id'];

export function activeFunnelTab(pathname: string): FunnelTab {
  const p = pathname.replace(/\/+$/, '');
  const hit = [...FUNNEL_TABS].reverse().find((t) => p === t.href || p.startsWith(`${t.href}/`));
  return hit?.id ?? 'overview';
}

export const STAGES = ['first_touch', 'engaged', 'nurtured', 'opted_in', 'converted'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABEL: Record<Stage, string> = {
  first_touch: 'First touch',
  engaged: 'Engaged',
  nurtured: 'Nurtured',
  opted_in: 'Opted in',
  converted: 'Converted',
};

/**
 * W11-01: the header's pill row (GladOS's order). Push now and Save now are
 * tabs again: the Overview route with ?focus=push|save. Counts show only
 * while a CRM is live (GET /funnel/status `counts`).
 */
export const HEADER_TABS = [
  { id: 'overview', label: 'Overview', href: '/funnel' },
  { id: 'attribution', label: 'Attribution', href: '/funnel/attribution' },
  { id: 'push', label: 'Push now', href: '/funnel', focus: 'push', count: 'push_now' },
  { id: 'save', label: 'Save now', href: '/funnel', focus: 'save', count: 'save_now' },
  { id: 'journeys', label: 'Journeys', href: '/funnel/journeys', count: 'journeys' },
  { id: 'archive', label: 'Archive', href: '/funnel/archive', count: 'archive' },
  { id: 'lead-magnets', label: 'Lead magnets', href: '/funnel/lead-magnets' },
] as const;
export type HeaderTab = (typeof HEADER_TABS)[number]['id'];

/** The header pill that's active: a focused Overview is its Push now or Save now tab. */
export function activeHeaderTab(tab: FunnelTab, focus: 'push' | 'save' | undefined): HeaderTab {
  return tab === 'overview' && focus ? focus : tab;
}

/** "Last 90 days": the period pill's words. */
export const PERIOD_PILL: Record<string, string> = { '30d': 'Last 30 days', '90d': 'Last 90 days', '365d': 'Last 12 months', all: 'All time' };

const DAYS: Record<string, number> = { '30d': 30, '90d': 90, '365d': 365 };

const shortDay = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * The compare pill (W11-01): the compared window as a date range, or "No
 * comparison". All time has no window before it.
 */
export function compareRangeLabel(period: string, compare: 'previous' | 'year' | 'none', today: Date = new Date()): string {
  const days = DAYS[period];
  if (compare === 'none' || !days) return 'No comparison';
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const curStart = new Date(end);
  curStart.setUTCDate(end.getUTCDate() - days + 1);
  let from: Date;
  let to: Date;
  if (compare === 'previous') {
    to = new Date(curStart);
    to.setUTCDate(curStart.getUTCDate() - 1);
    from = new Date(curStart);
    from.setUTCDate(curStart.getUTCDate() - days);
  } else {
    from = new Date(curStart);
    from.setUTCFullYear(curStart.getUTCFullYear() - 1);
    to = new Date(end);
    to.setUTCFullYear(end.getUTCFullYear() - 1);
  }
  return `${shortDay(from)} to ${shortDay(to)}`;
}

/** Weekday columns, Monday first (the dot matrix). */
export const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;
export const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** The decay map's buckets as the quiet filter takes them. */
export const QUIET_BUCKETS = ['0-7', '8-21', '22-45', '46-90'] as const;
export type QuietBucket = (typeof QUIET_BUCKETS)[number];

/** Money from minor units, in its own currency. A null is the absent mark's job, not this. */
export const cents = (amount: number, currency = 'USD') => money(amount / 100, currency);

export const PERIODS = ['30d', '90d', '365d', 'all'] as const;
export const ATTRIBUTION_PERIODS = ['7d', '30d', '90d'] as const;
export const PERIOD_LABEL: Record<string, string> = { '7d': '7 days', '30d': '30 days', '90d': '90 days', '365d': '12 months', all: 'All time' };
export const LANES = ['all', 'organic', 'ads', 'crm'] as const;
export const LANE_LABEL: Record<string, string> = { all: 'All lanes', organic: 'Organic', ads: 'Ads', crm: 'CRM' };
export const MAGNET_STATUSES = ['draft', 'live', 'paused', 'archived'] as const;
export type MagnetStatus = (typeof MAGNET_STATUSES)[number];
export const MAGNET_STATUS_LABEL: Record<MagnetStatus, string> = { draft: 'Draft', live: 'Live', paused: 'Paused', archived: 'Archived' };

const opt = <T extends z.ZodTypeAny>(s: T) => s.optional().catch(undefined);
/** Free text: the router parses `?q=123` as a number; it is still text. */
const text = (max: number) => z.union([z.string(), z.number()]).transform(String).pipe(z.string().max(max));

/** Every param any Funnel tab reads (§3.1). Unknown values fall back to the default. */
export const funnelSearchSchema = z.object({
  period: opt(z.enum(['7d', '30d', '90d', '365d', 'all'])),
  grain: opt(z.enum(['weekly', 'monthly'])),
  compare: opt(z.enum(['previous', 'year', 'none'])),
  lane: opt(z.enum(['organic', 'ads', 'crm', 'all'])),
  stage: opt(z.enum(STAGES)),
  source: opt(z.enum(['attio', 'gohighlevel'])),
  state: opt(z.enum(['active', 'stalled', 'converted'])),
  touch: opt(z.enum(['first', 'last'])),
  content: opt(text(200)),
  lead: opt(text(300)),
  magnet: opt(text(64)),
  focus: opt(z.enum(['push', 'save'])),
  quiet: opt(z.enum(['0-7', '8-21', '22-45', '46-90'])),
  series: opt(z.enum(['touches', 'stages'])),
  status: opt(z.enum(MAGNET_STATUSES)),
  q: opt(text(200)),
  sample: opt(z.union([z.literal('1'), z.literal(1)]).transform(() => 1 as const)),
});
export type FunnelSearch = z.infer<typeof funnelSearchSchema>;

export type FunnelParams = {
  period: string;
  grain: 'weekly' | 'monthly';
  compare: 'previous' | 'year' | 'none';
  lane: 'organic' | 'ads' | 'crm' | 'all';
  stage?: Stage;
  source?: 'attio' | 'gohighlevel';
  state?: 'active' | 'stalled' | 'converted';
  touch: 'first' | 'last';
  content?: string;
  lead?: string;
  magnet?: string;
  focus?: 'push' | 'save';
  quiet?: QuietBucket;
  series: 'touches' | 'stages';
  status?: MagnetStatus;
  q: string;
  sample: boolean;
};

/**
 * The params with their defaults for a tab: period 90d (Attribution 30d,
 * its own 7d / 30d / 90d), compare previous, grain weekly, lane all, first
 * touch. A period the tab doesn't take falls back to its default.
 */
export function funnelParams(search: FunnelSearch, tab: FunnelTab): FunnelParams {
  const attribution = tab === 'attribution';
  const allowed: readonly string[] = attribution ? ATTRIBUTION_PERIODS : PERIODS;
  const period = search.period && allowed.includes(search.period) ? search.period : attribution ? '30d' : '90d';
  return {
    period,
    grain: search.grain ?? 'weekly',
    compare: search.compare ?? 'previous',
    lane: search.lane ?? 'all',
    stage: search.stage,
    source: search.source,
    state: search.state,
    touch: search.touch ?? 'first',
    content: search.content,
    lead: search.lead,
    magnet: search.magnet,
    focus: search.focus,
    quiet: search.quiet,
    series: search.series ?? 'touches',
    status: search.status,
    q: search.q ?? '',
    sample: search.sample === 1,
  };
}

/** A search object without the defaults (so URLs stay short). */
export function compactSearch(s: Partial<FunnelSearch>): FunnelSearch {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) if (v !== undefined && v !== '' && v !== null) out[k] = v;
  return out as FunnelSearch;
}

/** Money in its own currency. Other currencies are never converted. */
export function money(amount: number | null | undefined, currency = 'USD'): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return 'Not reported';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: amount >= 1000 ? 0 : 2 }).format(amount);
  } catch {
    return `${amount.toLocaleString('en-US')} ${currency}`;
  }
}

export const count = (n: number) => Math.round(n).toLocaleString('en-US');

export function pct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'Rate not given';
  return `${(v * 100).toFixed(digits)}%`;
}

export function daysQuiet(d: number): string {
  return d === 1 ? '1 day quiet' : `${d} days quiet`;
}

/** A Trakyo rate: low sample reads "low sample", never a number. */
export type Rate = { value: number | null; low_sample: boolean };
export function rateText(r: Rate | null | undefined, kind: 'pct' | 'money' | 'days' = 'pct', currency = 'USD'): string {
  if (!r) return 'Rate not given';
  if (r.low_sample) return 'low sample';
  if (r.value === null) return 'Rate not given';
  if (kind === 'money') return money(r.value, currency);
  if (kind === 'days') return `${r.value.toFixed(1)} d`;
  return pct(r.value, r.value < 0.1 ? 1 : 0);
}

/** The likelihood cell: "Not scored" when no fields are mapped. */
export const likelihoodText = (l: number | null | undefined) => (l === null || l === undefined ? 'Not scored' : String(l));

/** A journey's sheet param: a CRM journey id, or a Trakyo lead (trakyo:<id>). */
export function leadKind(lead: string | undefined): { kind: 'journey' | 'trakyo'; id: string } | null {
  if (!lead) return null;
  if (lead.startsWith('trakyo:')) return { kind: 'trakyo', id: lead.slice('trakyo:'.length) };
  return { kind: 'journey', id: lead };
}

/** host + path for the Link column ("brody.example/kit"). */
export function linkLabel(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
    return `${u.host.replace(/^www\./, '')}${path}`;
  } catch {
    return url;
  }
}

/** The register's URL rule, as the API checks it (§4): https, a host, no username or password. */
export const INVALID_URL_MESSAGE = 'Use an https link with no username or password in it.';
export function validLiveURL(raw: string): boolean {
  const v = raw.trim();
  if (v === '') return true;
  if (!/^https:\/\//i.test(v)) return false;
  const authority = v.slice(8).split(/[/?#]/)[0] ?? '';
  if (authority === '' || authority.includes('@')) return false;
  try {
    return new URL(v).hostname !== '';
  } catch {
    return false;
  }
}

export const DELETE_STATEMENT = 'Deletes the register entry. The page itself is not touched.';

// ---- the W6 charts (funnel-step) ----

/** "37.5 %": the overview's conversion is a percent with one decimal (in the library's style, with a space). */
export const pctOneDecimal = (v: number) => `${(Math.round(v * 1000) / 10).toLocaleString('en-US')} %`;

/** The five stages for funnel-step: each count, and the server's conversion from the previous stage (a dash when it gave none). */
export function stageSteps(o: { stages: { stage: string; label: string; count: number; conv_from_prev: number | null }[] }): FunnelStage[] {
  return o.stages.map((s, i) => ({ id: s.stage, label: s.label, count: s.count, conversion: i === 0 ? undefined : s.conv_from_prev === null ? null : s.conv_from_prev / 100 }));
}

type CashStep = { metric: string; label: string; value: number; rate_from_prev: { label: string; value: number | null; low_sample: boolean; money: boolean } | null };

/**
 * Content to cash for funnel-step (§3.5): clicks, visits, forms and bookings as
 * counts, revenue as money with no bar. Each rate is the server's: a
 * `low_sample` rate reads "low sample", never a number; a missing one is a dash.
 */
export function cashSteps(a: { steps: CashStep[]; currency: string }): FunnelStage[] {
  return a.steps.map((s) => {
    const r = s.rate_from_prev;
    const revenue = s.metric === 'revenue';
    const note = r?.low_sample ? 'low sample' : r?.money && r.value !== null ? money(r.value, a.currency) : undefined;
    return {
      id: s.metric,
      label: s.label,
      count: s.value,
      display: revenue ? money(s.value, a.currency) : undefined,
      noBar: revenue || undefined,
      conversion: !r ? undefined : r.low_sample || r.money || r.value === null ? null : r.value,
      conversionNote: note,
    };
  });
}
