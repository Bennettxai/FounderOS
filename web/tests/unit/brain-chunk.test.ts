// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * W06-38: the Brain's graph loads as its own lazy chunk (the stage, the
 * engine and the Brain layouts): at most 60 KB gzip, with no d3-force in it
 * or in anything it imports; and scripts/fos/no-gbrain passes on web/src.
 */
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = mkdtempSync(path.join(tmpdir(), 'fos-brainchunk-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

/** d3-force's own property names survive minification. */
const D3_FORCE = /velocityDecay|alphaDecay|forceSimulation/;

describe('the Brain graph chunk', () => {
  it('is at most 60 KB gzip and imports no d3-force', { timeout: 180_000 }, () => {
    execFileSync(process.execPath, [path.join(WEB, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
      cwd: WEB,
      stdio: 'pipe',
      env: { ...process.env, VITE_FOS_TEST_HOOKS: '', VITE_FOS_API_URL: 'http://127.0.0.1:8801' },
    });
    const assets = path.join(out, 'assets');
    const js = readdirSync(assets).filter((f) => f.endsWith('.js'));
    const text = new Map(js.map((f) => [f, readFileSync(path.join(assets, f), 'utf8')]));
    // The stage's chunk: the one holding the overlay and the engine (its class names and the layout worker's name).
    const stage = js.filter((f) => text.get(f)!.includes('brain-overlay') && text.get(f)!.includes('kg-layout'));
    expect(stage, 'one chunk holds the stage and the engine').toHaveLength(1);
    const chunk = stage[0];
    const main = js.filter((f) => /^index-/.test(f));
    expect(main.some((f) => text.get(f)!.includes('brain-overlay')), 'the stage is not in the entry chunk').toBe(false);
    const gz = gzipSync(text.get(chunk)!).length;
    expect(gz / 1024, `${chunk}: ${(gz / 1024).toFixed(1)} KB gzip`).toBeLessThanOrEqual(60);
    // Everything it imports, transitively (static imports between chunks).
    const seen = new Set<string>();
    const walk = (f: string) => {
      if (seen.has(f)) return;
      seen.add(f);
      for (const m of text.get(f)!.matchAll(/from\s*"\.\/([^"]+\.js)"|import\s*"\.\/([^"]+\.js)"/g)) {
        const dep = m[1] ?? m[2];
        if (text.has(dep)) walk(dep);
      }
    };
    walk(chunk);
    // The entry chunk loads with the app on every page (it holds the routes that draw with d3-force
    // today); what the Brain adds is its own chunk and any other chunk it pulls in.
    const withD3 = [...seen].filter((f) => !main.includes(f) && D3_FORCE.test(text.get(f)!));
    expect(D3_FORCE.test(text.get(chunk)!), 'd3-force in the Brain chunk').toBe(false);
    expect(withD3, 'chunks with d3-force the Brain would load').toEqual([]);
    // The control: the pattern finds d3-force where it is (W07-19 took the last user, 2.0's skills tree, out of
    // the build, so the control reads d3-force's own minified bundle).
    expect(D3_FORCE.test(readFileSync(path.join(WEB, 'node_modules/d3-force/dist/d3-force.min.js'), 'utf8'))).toBe(true);
  });

  it('no-gbrain passes on web/src', () => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../../../scripts/fos/no-gbrain', import.meta.url)), path.join(WEB, 'src')], { encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
});
