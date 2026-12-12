import { z } from 'zod';

/**
 * The Lab's URL state (M03 §3.1). Sheets are URL params, one open at a time;
 * opening pushes history, Back closes; the inner tab `st` and version `ver`
 * replace history. Page filters ride along.
 */
const str = z.string().min(1).max(300).optional().catch(undefined);

export const labSearchSchema = z.object({
  post: str,
  event: str,
  idea: str,
  script: str,
  test: str,
  ask: str,
  setup: z.enum(['checklist', 'sources', 'schedule', 'spend', 'keys']).optional().catch(undefined),
  st: str,
  ver: z.coerce.number().int().min(1).optional().catch(undefined),
  sample: z.coerce.number().pipe(z.literal(1)).optional().catch(undefined),
  platform: str,
  class: str,
  state: str,
  // Today's period and Breakouts' window share one key (`period` is Usage's).
  days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).optional().catch(undefined),
  dual_high: z.coerce.number().pipe(z.literal(1)).optional().catch(undefined),
  mine: z.coerce.number().pipe(z.literal(1)).optional().catch(undefined),
  format: str,
  // Breakouts by one creator (W10-16): the network's Enter lands here.
  creator: str,
  quadrant: str,
  group: str,
  new: z.coerce.number().pipe(z.literal(1)).optional().catch(undefined),
});

export type LabSearch = z.infer<typeof labSearchSchema>;

/** Sheet precedence when several params are present (§3.1). */
export const SHEET_ORDER = ['script', 'test', 'event', 'idea', 'post', 'ask', 'setup'] as const;
export type OpenSheet = (typeof SHEET_ORDER)[number];

/** The one sheet to open. On /lab/ideas, `idea` selects the right pane instead. */
export function openSheet(s: LabSearch, pathname: string): { kind: OpenSheet; arg: string } | null {
  for (const k of SHEET_ORDER) {
    const v = s[k];
    if (v === undefined || v === '') continue;
    if (k === 'idea' && pathname.replace(/\/$/, '') === '/lab/ideas') continue;
    return { kind: k, arg: String(v) };
  }
  return null;
}

/** Search without any sheet params (closing a sheet). */
export function withoutSheets(s: LabSearch): LabSearch {
  const out: LabSearch = { ...s };
  for (const k of SHEET_ORDER) delete out[k];
  delete out.st;
  delete out.ver;
  return out;
}

/** Page filters as the API query (strings only, only the set ones). */
export function pageFilters(s: LabSearch, keys: readonly (keyof LabSearch)[]): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const k of keys) if (s[k] !== undefined) out[k] = String(s[k]);
  if (s.sample === 1) out.sample = '1';
  return out;
}
