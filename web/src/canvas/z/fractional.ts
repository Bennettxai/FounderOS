/**
 * Fractional z keys (C §3.2, C-15). A key is a base-62 fraction in (0, 1):
 * its digits are `0-9A-Za-z`, which sort bytewise in that order, so plain
 * string comparison (and Postgres `collate "C"`) orders windows. A key never
 * ends in `0`, so there is always room below it; at most 64 chars (K1).
 *
 * - `keyAfter(max)` (bring to front) bumps the first digit, so a run of
 *   fronts grows a key by one char only every 61 steps.
 * - `keyBetween(a, b)` takes the midpoint for an insert between two keys.
 * - A key over `RENUMBER_AT` (48) chars triggers one renumbering batch for
 *   the space (`renumber`), which hands back short, evenly spaced keys in the
 *   same order.
 *
 * The DOM order never changes: z maps to `z-index` by rank (`zRanks`).
 */

export const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
export const MAX_KEY = 64;
export const RENUMBER_AT = 48;

const val = (c: string | undefined): number => (c === undefined ? 0 : DIGITS.indexOf(c));

export function isValidKey(k: string): boolean {
  if (k.length < 1 || k.length > MAX_KEY || k.endsWith('0')) return false;
  for (const c of k) if (DIGITS.indexOf(c) < 0) return false;
  return true;
}

/** Bytewise comparison (the order Postgres `collate "C"` and the wire use). */
export const compareKeys = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The midpoint of two fractions a < b ("" is 0, null is 1). Greenspan's algorithm. */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = val(a[0]);
  const db = b !== null ? val(b[0]) : BASE;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da]! + midpoint(a.slice(1), null);
}

/**
 * A key above `a` ("" or null: the first key, `V`), short: the first digit
 * that isn't `z` bumped, the rest dropped. Past a run of `z`s it appends `1`
 * (not the middle), so the next 60 fronts stay at that length.
 */
export function keyAfter(a: string | null): string {
  if (!a) return 'V';
  return bump(a);
}
function bump(a: string): string {
  if (!a) return '1';
  const d = val(a[0]);
  if (d < BASE - 1) return DIGITS[d + 1]!;
  return a[0]! + bump(a.slice(1));
}

/** A key below `b` (null: the first key), short where it can be. */
export function keyBefore(b: string | null): string {
  if (!b) return 'V';
  const d = val(b[0]);
  if (d > 1) return DIGITS[d - 1]!;
  return midpoint('', b);
}

/** A key strictly between a and b (either may be null for "no bound"). */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && compareKeys(a, b) >= 0) throw new Error(`keyBetween: ${a} is not below ${b}`);
  if (b === null) return keyAfter(a);
  if (a === null) return keyBefore(b);
  return midpoint(a, b);
}

/** n keys, evenly spread and as short as possible, in ascending order. */
export function evenKeys(n: number): string[] {
  if (n <= 0) return [];
  let len = 1;
  while (BASE ** len - 1 < n * 2) len++;
  const span = BASE ** len;
  const out: string[] = [];
  for (let i = 1; i <= n; i++) {
    let v = Math.round((i * span) / (n + 1));
    let s = '';
    for (let j = 0; j < len; j++) {
      s = DIGITS[v % BASE]! + s;
      v = Math.floor(v / BASE);
    }
    out.push(s.replace(/0+$/, ''));
  }
  return out;
}

/** The highest key among items, or null. */
export function maxKey(keys: Iterable<string>): string | null {
  let m: string | null = null;
  for (const k of keys) if (m === null || k > m) m = k;
  return m;
}

/** Does any key need renumbering? */
export const needsRenumber = (keys: Iterable<string>): boolean => {
  for (const k of keys) if (k.length > RENUMBER_AT) return true;
  return false;
};

/** Short keys for every item, in the current order (ties by id). Returns only the items whose key changes. */
export function renumber<T extends { id: string; z: string }>(items: readonly T[]): Map<string, string> {
  const sorted = [...items].sort((a, b) => compareKeys(a.z, b.z) || compareKeys(a.id, b.id));
  const keys = evenKeys(sorted.length);
  const out = new Map<string, string>();
  sorted.forEach((it, i) => {
    if (it.z !== keys[i]) out.set(it.id, keys[i]!);
  });
  return out;
}

/** z-index by rank: 1 for the lowest key, n for the highest (ties by id). */
export function zRanks<T extends { id: string; z: string }>(items: Iterable<T>): Map<string, number> {
  const sorted = [...items].sort((a, b) => compareKeys(a.z, b.z) || compareKeys(a.id, b.id));
  return new Map(sorted.map((it, i) => [it.id, i + 1]));
}
