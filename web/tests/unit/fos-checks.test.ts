// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const SCRIPTS = fileURLToPath(new URL('../../../scripts/fos/', import.meta.url));
const dirs: string[] = [];

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'fos-check-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

function run(script: 'no-raw-colour' | 'no-emoji', dir: string) {
  const r = spawnSync(process.execPath, [join(SCRIPTS, script), dir], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('scripts/fos/no-raw-colour', () => {
  it.each([
    ['a hex colour', 'a.css', '.x { color: #fff; }'],
    ['an 8-digit hex colour', 'a.tsx', 'const c = "#11223344";'],
    ['rgb()', 'a.ts', 'const c = "rgb(1, 2, 3)";'],
    ['rgba()', 'a.css', '.x { background: rgba(0, 0, 0, 0.5); }'],
    ['hsl()', 'a.css', '.x { color: HSL(10 20% 30%); }'],
  ])('fails on %s', (_name, file, body) => {
    const r = run('no-raw-colour', fixture({ [file]: body }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('raw colour');
  });

  it('passes on tokens, anchors and entities', () => {
    const r = run(
      'no-raw-colour',
      fixture({
        'a.css': '.x { color: var(--g-ink); background: var(--g-card); }',
        'b.tsx': 'const href = "/connections#optimal-engine"; const id = "#main"; const e = "&#123;"; const h = "#add-key";',
      }),
    );
    expect(r.out).toContain('no-raw-colour: ok');
    expect(r.code).toBe(0);
  });
});

describe('scripts/fos/no-emoji', () => {
  const cp = (...points: number[]) => String.fromCodePoint(...points);

  it.each([
    ['a pictograph', cp(0x1f680)],
    ['a default-emoji symbol', cp(0x2705)],
    ['a text symbol forced to emoji with U+FE0F', cp(0x2764, 0xfe0f)],
    ['a flag', cp(0x1f1fa, 0x1f1f8)],
    ['a keycap', '1' + cp(0xfe0f, 0x20e3)],
    ['a text-default pictograph above U+1F000', cp(0x1f5a5)],
  ])('fails on %s', (_name, text) => {
    const r = run('no-emoji', fixture({ 'a.tsx': `const label = "${text}";` }));
    expect(r.code).toBe(1);
    expect(r.out).toContain('emoji U+');
  });

  it('passes on the text symbols the UI uses for shortcuts and arrows', () => {
    const r = run('no-emoji', fixture({ 'a.tsx': `const k = "${cp(0x2318)}K ${cp(0x21e7)} ${cp(0x2192)} ${cp(0x2197)} ${cp(0xa7)} ${cp(0x2014)}";` }));
    expect(r.out).toContain('no-emoji: ok');
    expect(r.code).toBe(0);
  });
});
