import type { Money, PeriodKind } from './api';

/**
 * The honest money line (M11 §3, §5): null is "Not reported", never 0; a
 * partly known figure says how many events didn't report; a figure with no
 * events at all is "Nothing recorded".
 */
export function fmtCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || Number.isNaN(cents)) return 'Not reported';
  const v = cents / 100;
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtMoney(m: Pick<Money, 'cents' | 'unknown_count'> | null | undefined): string {
  if (!m) return 'Not reported';
  if (m.cents === null) return m.unknown_count > 0 ? 'Not reported' : 'Nothing recorded';
  return m.unknown_count > 0 ? `${fmtCents(m.cents)} + ${m.unknown_count} not reported` : fmtCents(m.cents);
}

/** "+ 3 not reported", or empty. */
export function notReported(m: Pick<Money, 'unknown_count'> | null | undefined): string {
  return m && m.unknown_count > 0 ? `+ ${m.unknown_count} not reported` : '';
}

/** Dollars for a chart axis or a gauge (null stays null: a gap, never 0). */
export function dollars(cents: number | null | undefined): number | null {
  return cents === null || cents === undefined ? null : Math.round(cents) / 100;
}

export const fmtDollars = (v: number) => `$${v.toLocaleString('en-US', { minimumFractionDigits: v < 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

export const KIND_LABEL: Record<string, string> = {
  llm: 'Models',
  compute: 'Compute',
  apify: 'Apify',
  stt: 'Speech to text',
  storage: 'Storage',
  oe: 'OptimalEngine',
  other: 'Other',
};

export const DIM_LABEL: Record<string, string> = { agent: 'Agent', computer: 'Computer', module: 'Module', person: 'Person', kind: 'Kind', provider: 'Provider', model: 'Model' };

/** Today in the browser, YYYY-MM-DD. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseDay(at: string): Date {
  const [y, m, d] = at.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 12);
}

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The date one period before or after at (the period bar's arrows). */
export function stepPeriod(kind: PeriodKind, at: string, by: -1 | 1): string {
  const d = parseDay(at);
  if (kind === 'day') d.setDate(d.getDate() + by);
  else if (kind === 'week') d.setDate(d.getDate() + 7 * by);
  else {
    d.setDate(1);
    d.setMonth(d.getMonth() + by);
  }
  return iso(d);
}

export { iso as isoDay, parseDay };

/** A bucket start as an axis label: an hour for a day, a date otherwise. */
export function bucketLabel(start: string, bucket: 'hour' | 'day'): string {
  const d = new Date(start);
  return bucket === 'hour' ? `${String(d.getHours()).padStart(2, '0')}:00` : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** "Read 3 min ago" text, or null. */
export function readAgo(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} days`;
}
