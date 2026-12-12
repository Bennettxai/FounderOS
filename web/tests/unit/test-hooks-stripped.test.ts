import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * W06-09 and W06-11: a production build without VITE_FOS_TEST_HOOKS carries
 * no test hooks. Its code (every .js, .css and .html file) has 0 occurrences
 * of `__kgStats`, `kgTime` and `kgRenderer`, and no `/__kg-spike` page. The
 * source maps are left out of the scan: they hold the original sources by
 * design.
 */
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = mkdtempSync(path.join(tmpdir(), 'fos-nohooks-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe('a production build without the test hooks', () => {
  it('has no __kgStats, no __kgBrain, no kgTime, no kgRenderer and no /__kg-spike page', { timeout: 180_000 }, () => {
    execFileSync(process.execPath, [path.join(WEB, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
      cwd: WEB,
      stdio: 'pipe',
      env: { ...process.env, VITE_FOS_TEST_HOOKS: '', VITE_FOS_API_URL: 'http://127.0.0.1:8801' },
    });
    const code = files(out).filter((f) => /\.(js|css|html)$/.test(f));
    expect(code.length).toBeGreaterThan(10);
    const hits: Record<string, string[]> = { __kgStats: [], kgTime: [], kgRenderer: [], '__kg-spike': [], __kgSpike: [], __kgBrain: [], kgParticles: [] };
    for (const f of code) {
      const text = readFileSync(f, 'utf8');
      for (const k of Object.keys(hits)) if (text.includes(k)) hits[k].push(path.relative(out, f));
    }
    expect(hits).toEqual({ __kgStats: [], kgTime: [], kgRenderer: [], '__kg-spike': [], __kgSpike: [], __kgBrain: [], kgParticles: [] });
  });
});
