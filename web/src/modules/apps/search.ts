import type { AppRow } from './drawer-model';

/**
 * Drawer search (P-apps.md §3): case-insensitive, on the module name, its
 * route titles and its window page titles, by substring and by word prefix.
 * Results keep the group order (the caller filters rows in order).
 */
export function normalise(s: string): string {
  return s.toLocaleLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').trim();
}

/** The words of a label: split on anything that isn't a letter or digit. */
function words(s: string): string[] {
  return normalise(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** True when every word of the query starts a word of the label, or the label contains the query. */
export function matchesText(label: string, query: string): boolean {
  const q = normalise(query);
  if (!q) return true;
  if (normalise(label).includes(q)) return true;
  const lw = words(label);
  const qw = words(q);
  return qw.length > 0 && qw.every((w) => lw.some((l) => l.startsWith(w)));
}

export function matchesRow(row: Pick<AppRow, 'name' | 'titles'>, query: string): boolean {
  if (!normalise(query)) return true;
  return [row.name, ...row.titles].some((label) => matchesText(label, query));
}

export function filterRows<R extends Pick<AppRow, 'name' | 'titles'>>(rows: readonly R[], query: string): R[] {
  return rows.filter((r) => matchesRow(r, query));
}
