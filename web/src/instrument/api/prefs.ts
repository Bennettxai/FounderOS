/**
 * The Instrument's per-user prefs (B-73, migration 331): Calm, Show all and
 * the last level, per user per workspace, through
 * `GET|PUT /api/v1/fos/instrument/prefs`. The same answer carries whether the
 * Instrument is on for this server (`FOS_INSTRUMENT`, CR83).
 *
 * Until the route answers (an older server, or B-72's contract not bundled
 * yet), the prefs live in this tab only and the Instrument stays off: the
 * 2.1 Brain is what ships while FOS_INSTRUMENT is off.
 */
import { queryOptions } from '@tanstack/react-query';
import { API_BASE_URL } from '@/api/config';
import { CSRF_HEADER, getCsrfToken } from '@/api/csrf';
import { getWorkspaceId } from '@/api/workspace';
import type { Level } from '../stage/controller';

export type InstrumentPrefs = {
  calm: boolean;
  show_all_docs: boolean;
  last_level: Level | null;
  /** FOS_INSTRUMENT on this server (CR83). */
  instrument: 'on' | 'off';
};

export const PREFS_PATH = '/api/v1/fos/instrument/prefs';
export const prefsKey = ['instrument', 'prefs'] as const;

const DEFAULTS: InstrumentPrefs = { calm: false, show_all_docs: false, last_level: null, instrument: 'off' };

async function headers(extra: Record<string, string> = {}, write = false): Promise<Record<string, string>> {
  const h: Record<string, string> = { 'X-Workspace-ID': getWorkspaceId() ?? '', ...extra };
  if (write) {
    const csrf = await getCsrfToken().catch(() => null);
    if (csrf) h[CSRF_HEADER] = csrf;
  }
  return h;
}

function parse(v: unknown): InstrumentPrefs {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const lvl = o.last_level;
  return {
    calm: o.calm === true,
    show_all_docs: o.show_all_docs === true,
    last_level: lvl === 'dial' || lvl === 'department' || lvl === 'documents' ? lvl : null,
    instrument: o.instrument === 'on' ? 'on' : 'off',
  };
}

export async function fetchPrefs(): Promise<InstrumentPrefs> {
  try {
    const res = await fetch(`${API_BASE_URL}${PREFS_PATH}`, { credentials: 'include', headers: await headers() });
    if (!res.ok) return DEFAULTS;
    return parse(await res.json());
  } catch {
    return DEFAULTS;
  }
}

export const prefsQuery = queryOptions({ queryKey: prefsKey, queryFn: fetchPrefs, staleTime: 60_000 });

/** Save some prefs (the caller's own row). A failed save keeps the change in this tab. */
export async function putPrefs(patch: Partial<Omit<InstrumentPrefs, 'instrument'>>): Promise<InstrumentPrefs | null> {
  try {
    const res = await fetch(`${API_BASE_URL}${PREFS_PATH}`, {
      method: 'PUT',
      credentials: 'include',
      headers: await headers({ 'Content-Type': 'application/json' }, true),
      body: JSON.stringify(patch),
    });
    if (!res.ok) return null;
    return parse(await res.json());
  } catch {
    return null;
  }
}
