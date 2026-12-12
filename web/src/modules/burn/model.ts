import type { ActivityDay, ActivityLevel } from '@/components/ui/activity-grid';
import type { BurnYear } from './api';

/**
 * The year grid's pure model (W04 §3.3): the server sends Monday-first days
 * ending today (days after today are left out); the kit ActivityGrid lays
 * them as 53 week columns by 7 day rows. A day the server sends with burn
 * null is unrecorded (hollow); days after today draw nothing.
 */

export const WEEKS = 53;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A token count, short: 950, 48.2K, 1.5M, 2.1B. */
export function short(n: number): string {
  const t = (v: number) => {
    const s = v.toFixed(1);
    return s.endsWith('.0') ? s.slice(0, -2) : s;
  };
  if (n >= 1e9) return `${t(n / 1e9)}B`;
  if (n >= 1e6) return `${t(n / 1e6)}M`;
  if (n >= 1e3) return `${t(n / 1e3)}K`;
  return String(Math.round(n));
}

const utc = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
};

/** "Tue 18 Nov 2026". */
export function dayLabel(day: string): string {
  const d = utc(day);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "18 Nov 2026" (the busiest day). */
export function shortDate(day: string): string {
  const d = utc(day);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "Tue 18 Nov 2026 · 4.2M tokens", or "Not recorded". */
export function cellTitle(day: string | null, burn: number | null): string {
  if (!day) return '';
  if (burn === null) return `${dayLabel(day)} · Not recorded`;
  return `${dayLabel(day)} · ${short(burn)} tokens`;
}

/**
 * The server's days as the kit ActivityGrid's days: level 0 to 4 for a
 * recorded day (a quiet day is 0), null for an unrecorded one (hollow), and
 * the burn as the value. Days after today aren't sent, and draw nothing.
 */
export function activityDays(y: Pick<BurnYear, 'days'>): ActivityDay[] {
  return y.days.map((d) => (d.burn === null || d.level === null ? { date: d.day, level: null } : { date: d.day, level: Math.max(0, Math.min(4, Math.round(d.level))) as ActivityLevel, value: d.burn }));
}

/** "Read 2 min ago", "Read just now", or "" when never read. */
export function readAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'Read just now.';
  const m = Math.round(s / 60);
  if (m < 60) return `Read ${m} min ago.`;
  const h = Math.round(m / 60);
  if (h < 48) return `Read ${h} h ago.`;
  return `Read ${Math.round(h / 24)} days ago.`;
}

/** The footnote: the server's sentence, then how long ago it was read. */
export function footnote(y: Pick<BurnYear, 'footnote' | 'read_at'>, now = Date.now()): string {
  return [y.footnote, readAgo(y.read_at, now)].filter(Boolean).join(' ');
}

/** "3 days", "1 day". */
export function days(n: number): string {
  return n === 1 ? '1 day' : `${n} days`;
}

export const LANE_ORDER = ['board', 'sessions', 'terminal', 'automation', 'unknown'] as const;
