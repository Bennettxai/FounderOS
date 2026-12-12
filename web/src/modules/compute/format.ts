import type { Computer as PickerComputer } from '@/components/computer-picker';
import type { ComputeKind, ComputeStatus, PickerOption } from './api';

/**
 * The honest rate line (GladOS fmtRate parity, M06 §6.7): null is absent
 * (no number), under 1 credit an hour is "under $0.01/h", otherwise
 * "X credits/h (about $Y/h)" at 1 credit = 1 cent unless told otherwise.
 */
export function fmtRate(centsPerHour: number | null | undefined, centsPerCredit = 1): string | null {
  if (centsPerHour === null || centsPerHour === undefined || Number.isNaN(centsPerHour)) return null;
  if (centsPerHour < 1) return 'under $0.01/h';
  const credits = centsPerHour / centsPerCredit;
  const c = Number.isInteger(credits) ? String(credits) : credits.toFixed(2);
  return `${c} credits/h (about $${(centsPerHour / 100).toFixed(2)}/h)`;
}

/** Burn per hour in dollars, or null when no rate is known. */
export function fmtBurn(cents: number | null | undefined): string | null {
  if (cents === null || cents === undefined) return null;
  return `$${(cents / 100).toFixed(2)}/h`;
}

export const KIND_LABEL: Record<ComputeKind, string> = {
  miosa_computer: 'Cloud computer',
  miosa_sandbox: 'Cloud sandbox',
  own_machine: 'Mac',
};

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'err';

export function statusTone(s: ComputeStatus): Tone {
  switch (s) {
    case 'running':
      return 'ok';
    case 'making':
    case 'starting':
    case 'stopping':
    case 'waiting':
      return 'accent';
    case 'offline':
    case 'unknown':
      return 'warn';
    case 'error':
      return 'err';
    default:
      return 'neutral';
  }
}

/** "12 s", "4 min", "2 h", "3 days" ago, from now. */
export function ago(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} days`;
}

/** Time left on a sandbox's TTL as words, or null. */
export function ttlLeft(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (s <= 0) return 'Expired';
  if (s < 3600) return `${Math.ceil(s / 60)} min left`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min left`;
}

/** Map a picker option to the library computer-picker's shape (§3.6). */
export function toPickerComputer(o: PickerOption): PickerComputer {
  const st: PickerComputer['status'] =
    o.status === 'running' ? 'running' : o.status === 'making' || o.status === 'starting' || o.status === 'stopping' ? 'starting' : o.status === 'error' || o.status === 'unknown' || o.status === 'gone' ? 'error' : o.id === 'any' ? 'running' : 'stopped';
  const kind: PickerComputer['kind'] = o.kind === 'own_machine' ? 'mac' : o.kind ? 'cloud' : 'server';
  // The rate text is the cost; "Rate not given" is no number, so it reads as
  // the detail rather than a price.
  const cost = o.rate_text && o.rate_text !== 'Rate not given' ? o.rate_text : null;
  const detail = [o.takes_work ? null : o.reason, o.takes_work && o.reason ? o.reason : null, o.rate_text === 'Rate not given' ? 'Rate not given' : null].filter(Boolean).join(' · ');
  return { id: o.id, name: o.name, kind, status: st, cost, detail: detail || undefined };
}
