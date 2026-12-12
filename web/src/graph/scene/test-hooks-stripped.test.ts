import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * B-50 (spec/v3/workstreams/B-brain.md §6.9): the creature layer's test hook
 * is built in only with VITE_FOS_TEST_HOOKS=1. A production build's code has
 * no `__creatureLayer`, and the layer itself still ships (it is what draws
 * flights). The W06 hooks keep their own check in
 * tests/unit/test-hooks-stripped.test.ts.
 */
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const out = mkdtempSync(path.join(tmpdir(), 'fos-crt-nohooks-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe('a production build without the test hooks', () => {
  it('has no __creatureLayer', { timeout: 240_000 }, () => {
    execFileSync(process.execPath, [path.join(WEB, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
      cwd: WEB,
      stdio: 'pipe',
      env: { ...process.env, VITE_FOS_TEST_HOOKS: '', VITE_FOS_API_URL: 'http://127.0.0.1:8801' },
    });
    const code = files(out).filter((f) => /\.(js|css|html)$/.test(f));
    expect(code.length).toBeGreaterThan(10);
    const hits = code.filter((f) => readFileSync(f, 'utf8').includes('__creatureLayer')).map((f) => path.relative(out, f));
    expect(hits).toEqual([]);
  });
});
