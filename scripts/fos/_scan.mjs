// Shared file walker for the scripts/fos checks (SPEC §6.15). Node only, no dependencies.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WEB = join(REPO, 'web');

const TEXT = /\.(?:[cm]?[jt]sx?|css|html?|svg|json|md|mdx|txt|ya?ml)$/i;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);

/** Every text file under the given roots (default: web/src), as absolute paths. */
export function walk(roots) {
  const out = [];
  const visit = (p) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const name of readdirSync(p)) if (!SKIP_DIRS.has(name)) visit(join(p, name));
    } else if (TEXT.test(p)) out.push(p);
  };
  for (const r of roots) if (existsSync(r)) visit(r);
  return out.sort();
}

/** Roots from argv (paths relative to the cwd), else web/src. */
export function rootsFromArgs(argv) {
  const args = argv.filter((a) => !a.startsWith('-'));
  return args.length ? args.map((a) => resolve(a)) : [join(WEB, 'src')];
}

/** Files under web/ that the glass library owns, from web/fos-library.json. */
export function libraryFiles() {
  const p = join(WEB, 'fos-library.json');
  if (!existsSync(p)) return new Set();
  const doc = JSON.parse(readFileSync(p, 'utf8'));
  return new Set((doc.files ?? []).map((f) => join(WEB, f)));
}

/** Matches of `re` (global) in `text`, as { line, col, match }. */
export function findAll(text, re) {
  const hits = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    re.lastIndex = 0;
    for (const m of line.matchAll(re)) hits.push({ line: i + 1, col: (m.index ?? 0) + 1, match: m[0] });
  });
  return hits;
}

export function rel(p) {
  return relative(process.cwd(), p) || p;
}

export function posix(p) {
  return p.split(sep).join('/');
}
