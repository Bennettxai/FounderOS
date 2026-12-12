// S-H-10 (S §3 H7, I7): the `/s` guest app carries no harness, daemon or
// importer code. Its module graph (every static import, re-export and
// dynamic import() reachable from web/s.html's entry, through the `@/`
// alias) must reach no file under src/modules/terminals/** and no file that
// touches Electron's operator-only bridges (window.fos.local, window.fos.term).
//
// The `/s` entry is M's (M-41, web/s.html -> src/guest/main.tsx) and lands in
// P4. Before the P4 gate a missing entry is reported and skipped; from the P4
// gate on (FOS22_PHASE or the newest fos22-p<n> tag, scripts/fos/s22-phase.mjs)
// a missing entry fails. The walker itself is proved now, on fixtures.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { currentPhase, reached } from '../../../scripts/fos/s22-phase.mjs';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js'];
const SPEC = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Forbidden by path (relative to web/) and by content. */
const BAD_PATH = /^src\/modules\/terminals\//;
const BAD_TEXT = /\bfos\??\.(local|term)\b/;

function resolveSpec(from: string, spec: string, root: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(root, 'src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else if (spec.startsWith('/')) base = path.join(root, spec);
  else return null; // a package: outside the app's own code
  for (const e of EXTS) {
    const p = base + e;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return null;
}

/** Every app file reachable from an HTML entry's module scripts. */
export function guestGraph(html: string, root: string): string[] {
  const text = fs.readFileSync(html, 'utf8');
  const entries = [...text.matchAll(/<script[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/g)].map((m) => resolveSpec(html, m[1], root));
  if (entries.length === 0 || entries.some((e) => !e)) throw new Error(`${path.relative(root, html)} names no module entry the walker can find`);
  const seen = new Set<string>();
  const todo = entries as string[];
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    if (!/\.(m?[jt]sx?)$/.test(f)) continue;
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(SPEC)) {
      const r = resolveSpec(f, m[1] ?? m[2] ?? m[3], root);
      if (r && !seen.has(r)) todo.push(r);
    }
  }
  return [...seen];
}

/** The graph's files that a guest bundle must never carry, with why. */
export function violations(html: string, root: string): string[] {
  const out: string[] = [];
  for (const f of guestGraph(html, root)) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    if (BAD_PATH.test(rel)) out.push(`${rel}: terminal module`);
    else if (BAD_TEXT.test(fs.readFileSync(f, 'utf8'))) out.push(`${rel}: touches window.fos.local or window.fos.term`);
  }
  return out;
}

function fixture(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's22-bundles-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

describe('S-H-10: the /s guest bundle has no terminal, harness or importer code', () => {
  it('the walker finds a terminal module through the alias, a re-export and a dynamic import', () => {
    const html = '<script type="module" src="/src/guest/main.tsx"></script>';
    const clean = fixture({
      's.html': html,
      'src/guest/main.tsx': "import { a } from './a';\nconst k = () => import('@/kinds/notes');\n",
      'src/guest/a.ts': "export * from '../lib/text';\nexport const a = 1;\n",
      'src/lib/text.ts': 'export const t = 1;\n',
      'src/kinds/notes.tsx': "import React from 'react';\nexport default 1;\n",
      'src/modules/terminals/page.tsx': 'export const never = 1;\n',
    });
    expect(violations(path.join(clean, 's.html'), clean)).toEqual([]);
    expect(guestGraph(path.join(clean, 's.html'), clean).length).toBe(4);

    const viaDynamic = fixture({
      's.html': html,
      'src/guest/main.tsx': "const k = () => import('@/modules/terminals/window');\n",
      'src/modules/terminals/window/index.tsx': 'export default 1;\n',
    });
    expect(violations(path.join(viaDynamic, 's.html'), viaDynamic)).toEqual(['src/modules/terminals/window/index.tsx: terminal module']);

    const viaBridge = fixture({
      's.html': html,
      'src/guest/main.tsx': "export { x } from './x';\n",
      'src/guest/x.ts': 'export const x = () => window.fos?.local?.pty;\n',
    });
    expect(violations(path.join(viaBridge, 's.html'), viaBridge)).toEqual(['src/guest/x.ts: touches window.fos.local or window.fos.term']);
  });

  it('the real /s entry (web/s.html, M-41) reaches none of it', (ctx) => {
    const html = path.join(WEB, 's.html');
    if (!fs.existsSync(html)) {
      const phase = currentPhase();
      if (reached('P4', phase)) throw new Error('web/s.html is missing at the P4 gate: M-41 builds the /s guest entry, and S-H-10 checks its module graph');
      ctx.skip(`web/s.html doesn't exist yet: the /s guest entry is M-41 (P4); held until the P4 gate (now ${phase ?? 'no gate'})`);
      return;
    }
    expect(violations(html, WEB)).toEqual([]);
  });
});
