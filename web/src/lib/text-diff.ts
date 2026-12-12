/**
 * Line and word diffs for the Diff item (SPEC §14.2.22): a longest common
 * subsequence over lines, then over words inside a removed line and the added
 * line that replaces it. Pure and dependency-free.
 */
export type DiffKind = 'same' | 'del' | 'add';
export type DiffToken = { kind: DiffKind; text: string };
/** `a` and `b` are 1-based line numbers in the old and new text (absent on the side a line is not in). */
export type DiffLine = { kind: DiffKind; text: string; a?: number; b?: number; tokens?: DiffToken[] };

/** Above this many cells (old lines × new lines) the LCS is skipped: everything old is removed, everything new added. */
export const DIFF_CELL_CAP = 4_000_000;

function lcs<T>(a: readonly T[], b: readonly T[]): DiffKind[] {
  const n = a.length;
  const m = b.length;
  if (n * m > DIFF_CELL_CAP) return [...a.map(() => 'del' as const), ...b.map(() => 'add' as const)];
  // dp[i][j] = LCS length of a[i..] and b[j..]
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffKind[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push('same');
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push('del');
      i++;
    } else {
      out.push('add');
      j++;
    }
  }
  while (i++ < n) out.push('del');
  while (j++ < m) out.push('add');
  return out;
}

/** Words and the spaces between them, so joining the tokens gives the line back. */
const words = (s: string) => s.match(/\s+|[^\s]+/g) ?? [];

export function diffWords(before: string, after: string): DiffToken[] {
  const a = words(before);
  const b = words(after);
  const ops = lcs(a, b);
  const out: DiffToken[] = [];
  let i = 0;
  let j = 0;
  for (const op of ops) {
    const text = op === 'add' ? b[j++] : a[i++];
    if (op === 'same') j++;
    const last = out[out.length - 1];
    if (last && last.kind === op) last.text += text;
    else out.push({ kind: op, text });
  }
  return out;
}

/**
 * The line diff of two texts. A run of removed lines followed by the same
 * number of added lines is paired, and each pair carries word tokens.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  const ops = lcs(a, b);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  for (const op of ops) {
    if (op === 'same') out.push({ kind: 'same', text: a[i], a: ++i, b: ++j });
    else if (op === 'del') out.push({ kind: 'del', text: a[i], a: ++i });
    else out.push({ kind: 'add', text: b[j], b: ++j });
  }
  // pair equal-length del/add runs for word-level marks
  for (let k = 0; k < out.length; ) {
    if (out[k].kind !== 'del') {
      k++;
      continue;
    }
    let d = k;
    while (d < out.length && out[d].kind === 'del') d++;
    let e = d;
    while (e < out.length && out[e].kind === 'add') e++;
    if (e - d === d - k) {
      for (let p = 0; p < d - k; p++) {
        const tokens = diffWords(out[k + p].text, out[d + p].text);
        out[k + p].tokens = tokens.filter((t) => t.kind !== 'add');
        out[d + p].tokens = tokens.filter((t) => t.kind !== 'del');
      }
    }
    k = e;
  }
  return out;
}

/** Folds runs of unchanged lines longer than 2 × `context` into a marker, keeping `context` lines around each change. */
export type DiffRow = DiffLine | { kind: 'fold'; count: number };
export function foldUnchanged(lines: readonly DiffLine[], context = 3): DiffRow[] {
  const changed = lines.map((l) => l.kind !== 'same');
  if (!changed.some(Boolean)) return [...lines];
  const keep = lines.map((_, i) => {
    for (let d = -context; d <= context; d++) if (changed[i + d]) return true;
    return false;
  });
  const out: DiffRow[] = [];
  for (let i = 0; i < lines.length; ) {
    if (keep[i]) {
      out.push(lines[i++]);
      continue;
    }
    let j = i;
    while (j < lines.length && !keep[j]) j++;
    out.push({ kind: 'fold', count: j - i });
    i = j;
  }
  return out;
}

// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
