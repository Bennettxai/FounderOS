// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// M10-U05: scripts/fos/no-raw-setup-href fails on a hand-written Set up href.
const SCRIPT = fileURLToPath(new URL('../../../../scripts/fos/no-raw-setup-href', import.meta.url));
const dirs: string[] = [];

function run(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'fos-setup-href-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('scripts/fos/no-raw-setup-href', () => {
  it.each([
    ['a hash link', 'const href = "/connections#zernio";'],
    ['a template link', 'const href = `/connections?return=${p}#llm`;'],
    ['a router link', '<Link to="/connections" hash="gmail" />'],
    ['a single-quoted link', "navigate({ to: '/connections' })"],
  ])('fails on %s', (_n, body) => {
    const r = run({ 'a.tsx': body });
    expect(r.code).toBe(1);
    expect(r.out).toContain('raw Set up href');
  });

  it('passes on setupHrefFor and on other paths', () => {
    const r = run({ 'a.tsx': 'const h = setupHrefFor("zernio"); const x = "/connections-archive"; const y = "/settings#a";' });
    expect(r.out).toContain('no-raw-setup-href: ok');
    expect(r.code).toBe(0);
  });

  it('passes on the app itself', () => {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
    expect(r.stdout + r.stderr).toContain('no-raw-setup-href: ok');
    expect(r.status).toBe(0);
  });
});
