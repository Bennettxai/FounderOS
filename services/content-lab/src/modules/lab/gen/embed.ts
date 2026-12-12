/**
 * The local embedder `local-hash-v1` (M03 §6.4 M4): a hashed bag of words and
 * word pairs in 256 dimensions, L2-normalised. Free, deterministic, no model.
 * The dedupe threshold 0.82 is a starting point checked by live check LC-6.
 */
export const EMBEDDER = "local-hash-v1";
export const DIMS = 256;
export const DEDUPE_COSINE: Record<string, number> = { "local-hash-v1": 0.82, "text-embedding-3-small": 0.9 };

const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "is", "it", "this", "that", "my", "your", "i", "you", "how", "what"]);

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9$%\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith("s") ? t.slice(0, -1) : t));
}

export function embed(text: string): number[] {
  const v = new Array<number>(DIMS).fill(0);
  const ts = tokens(text);
  const add = (key: string, w: number) => {
    const h = fnv1a(key);
    v[h % DIMS] += h & 0x80000000 ? -w : w;
  };
  ts.forEach((t, i) => {
    add(t, 1);
    if (i > 0) add(`${ts[i - 1]} ${t}`, 0.5);
  });
  const norm = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
  return norm > 0 ? v.map((x) => x / norm) : v;
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i];
  return s;
}

/** Mean pairwise cosine as a whole percent ("ideas are 31% alike"); null under 5 ideas. */
export function spreadPct(vectors: readonly (readonly number[])[]): number | null {
  if (vectors.length < 5) return null;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < vectors.length; i++) for (let j = i + 1; j < vectors.length; j++) {
    sum += cosine(vectors[i], vectors[j]);
    n++;
  }
  return Math.max(0, Math.round((100 * sum) / n));
}
