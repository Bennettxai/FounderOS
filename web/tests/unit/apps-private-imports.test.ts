import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * P-23 (P-apps.md §4.3, D53): the private-import ratchet. Studio and
 * Content Lab are private; every other module is public. This lists every
 * public file (web and Go) that imports a private path, and the list must
 * equal web/tests/fixtures/apps/private-imports.json or be a subset of it:
 * it may shrink and never grow.
 */
const ROOT = join(__dirname, '..', '..', '..');
const MANIFESTS = join(ROOT, 'desktop/backend-go/internal/founderos/modules/manifests');
const GO_MODULE = 'github.com/rhl/businessos-backend/';

type Manifest = { id: string; x_fos?: { private?: boolean; private_paths?: string[] } };
const manifests: Manifest[] = readdirSync(MANIFESTS).map((f) => JSON.parse(readFileSync(join(MANIFESTS, f), 'utf8')) as Manifest);

/** The private folders, from the manifests' private_paths ("dir/**"). */
export const PRIVATE_DIRS = manifests.flatMap((m) => (m.x_fos?.private ? (m.x_fos.private_paths ?? []) : [])).map((g) => g.replace(/\/\*\*$/, ''));

const isPrivate = (rel: string) => PRIVATE_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`));

function walk(rel: string, ext: RegExp): string[] {
  const p = join(ROOT, rel);
  return readdirSync(p).flatMap((n) => {
    if (n === 'node_modules' || n === 'dist' || n.startsWith('.')) return [];
    const r = `${rel}/${n}`;
    return statSync(join(ROOT, r)).isDirectory() ? walk(r, ext) : ext.test(n) ? [r] : [];
  });
}

/** The repo path a web import specifier names, or null when it isn't a source path. */
function resolveWeb(from: string, spec: string): string | null {
  if (spec.startsWith('@/')) return `web/src/${spec.slice(2)}`;
  if (spec.startsWith('.')) return relative(ROOT, join(ROOT, from, '..', spec));
  return null;
}

export function webImports(file: string, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
    const r = resolveWeb(file, m[1]);
    if (r) out.push(r);
  }
  return out;
}

export function goImports(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/"(github\.com\/rhl\/businessos-backend\/[^"]+)"/g)) out.push(`desktop/backend-go/${m[1].slice(GO_MODULE.length)}`);
  return out;
}

export function publicImportersOfPrivate(): string[] {
  const hits = new Set<string>();
  for (const f of walk('web/src', /\.(ts|tsx)$/).concat(walk('web/tests', /\.(ts|tsx)$/))) {
    // This file quotes import lines as examples; it imports nothing private.
    if (isPrivate(f) || f === 'web/tests/unit/apps-private-imports.test.ts') continue;
    if (webImports(f, readFileSync(join(ROOT, f), 'utf8')).some(isPrivate)) hits.add(f);
  }
  for (const f of walk('desktop/backend-go', /\.go$/)) {
    if (isPrivate(f)) continue;
    if (goImports(readFileSync(join(ROOT, f), 'utf8')).some(isPrivate)) hits.add(f);
  }
  return [...hits].sort();
}

describe('P-23: the private-import ratchet', () => {
  it('Studio and Content Lab are the private modules', () => {
    expect(manifests.filter((m) => m.x_fos?.private).map((m) => m.id).sort()).toEqual(['contentlab', 'studio']);
    expect(PRIVATE_DIRS).toContain('web/src/modules/studio');
    expect(PRIVATE_DIRS).toContain('desktop/backend-go/internal/founderos/contentlab');
  });

  it('public files importing private paths only shrink', () => {
    const allowed = new Set((JSON.parse(readFileSync(join(__dirname, '../fixtures/apps/private-imports.json'), 'utf8')) as { files: string[] }).files);
    const found = publicImportersOfPrivate();
    expect(found.filter((f) => !allowed.has(f)), 'new public importers of private code').toEqual([]);
  });

  it('reads imports the way the code writes them', () => {
    expect(webImports('web/src/app/routeTree.gen.ts', "import { Route as S } from './routes/studio/route'")).toEqual(['web/src/app/routes/studio/route']);
    expect(webImports('web/src/x.ts', "import { a } from '@/modules/lab/api'; const m = await import('@/modules/studio/x')")).toEqual(['web/src/modules/lab/api', 'web/src/modules/studio/x']);
    expect(goImports('import (\n\t"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"\n)')).toEqual(['desktop/backend-go/internal/founderos/studio/importglados']);
  });
});
