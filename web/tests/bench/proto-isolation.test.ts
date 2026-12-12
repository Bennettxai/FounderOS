// @vitest-environment node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * C-06, then C-35: the throwaway prototype (tests/bench/canvas-proto) was
 * kept apart from web/src while it measured the budgets, and C-35 deleted
 * it once the sweep re-run on the engine agreed with budgets.json within
 * one step (2026-12-11). It is gone, nothing names it, and none of its
 * symbols reaches an app build.
 */
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROTO = path.join(WEB, 'tests/bench/canvas-proto');
const SRC = path.join(WEB, 'src');

function walk(dir: string, keep: (f: string) => boolean, skip: (d: string) => boolean = () => false): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules' && !skip(p)) out.push(...walk(p, keep, skip));
    } else if (keep(p)) out.push(p);
  }
  return out;
}

/** Strings only the prototype had: its hook, its route and its title. */
const MARKERS = ['__canvasBench', '__canvas-proto', 'Canvas benchmark prototype'];

describe('the canvas prototype is gone', () => {
  it('web/tests/bench/canvas-proto/ is deleted', () => {
    expect(existsSync(PROTO)).toBe(false);
  });

  it('nothing in web/src, the perf specs, the bench or the config names it', () => {
    const files = [
      ...walk(SRC, (p) => /\.(ts|tsx|css)$/.test(p)),
      ...walk(path.join(WEB, 'tests/e2e/canvas'), (p) => /\.ts$/.test(p)),
      ...walk(path.join(WEB, 'tests/bench'), (p) => /\.(ts|mjs)$/.test(p) && !p.endsWith('proto-isolation.test.ts')),
      path.join(WEB, 'playwright.config.ts'),
    ];
    for (const f of files) expect(/canvas-proto|__canvasBench\b|openProto|protoUrl/.test(readFileSync(f, 'utf8')), path.relative(WEB, f)).toBe(false);
  });

  it('nothing in web/src imports the bench', () => {
    for (const f of walk(SRC, (p) => /\.(ts|tsx|css)$/.test(p))) expect(/tests\/bench/.test(readFileSync(f, 'utf8')), path.relative(WEB, f)).toBe(false);
  });

  const builds = [path.join(WEB, 'dist'), path.join(WEB, 'node_modules/.cache/fos-canvas-dist')].filter((d) => existsSync(path.join(d, 'index.html')));
  it.skipIf(builds.length === 0)('no prototype symbol in an app build (web/dist, or perf-canvas’s build)', () => {
    for (const dir of builds) {
      const files = walk(dir, (f) => /\.(js|mjs|html|css)$/.test(f), (d) => /__canvas-(proto|fixtures)$/.test(d));
      expect(files.length, dir).toBeGreaterThan(0);
      for (const f of files) {
        const text = readFileSync(f, 'utf8');
        for (const m of MARKERS) expect(text.includes(m), `${path.relative(WEB, f)} contains ${m}`).toBe(false);
      }
    }
  });
});
