// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/** M07-B11: scripts/fos/no-gbrain fails on any trace of GladOS's old brain. */
const SCRIPT = fileURLToPath(new URL('../../../scripts/fos/no-gbrain', import.meta.url));
const dirs: string[] = [];

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'fos-nogbrain-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

function run(dir: string) {
  const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// The names are built from parts so this test file never trips the scan.
const NAMES = ['g' + 'brain', 'g-' + 'brain', 'G-' + 'Brain', 'brain' + '-store'];

describe('scripts/fos/no-gbrain', () => {
  it.each(NAMES)('fails on %s', (name) => {
    const r = run(fixture({ 'a.ts': `const x = '${name} doctor';` }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('removed');
  });
  it.each(['database', 'knowledge', 'drift'])('fails on an app/routes/%s route', (route) => {
    const r = run(fixture({ [`app/routes/${route}.tsx`]: 'export {};' }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('/brain');
  });
  it('fails on a Go file', () => {
    expect(run(fixture({ 'x.go': `package x // ${NAMES[0]}` })).code).toBe(1);
  });
  it('passes clean code and the real tree', () => {
    expect(run(fixture({ 'a.ts': "const brain = 'Brain';", 'app/routes/brain/tree.tsx': 'export {};' })).code).toBe(0);
    const real = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
    expect(real.status, real.stdout + real.stderr).toBe(0);
  });
});
