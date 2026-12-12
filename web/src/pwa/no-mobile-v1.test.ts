import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// W14-30: no FounderOS code or contract path calls upstream's /api/mobile/v1
// (W14 §4.6: wrong data, a chat send that streams nothing, and an IDOR, R06
// F-07). The phone uses the same /api/v1/fos routes as the web app.

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '..');
const MOBILE = /\/api\/mobile\/v1|api\/mobile\b|mobile\/v1\//;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) && !n.endsWith('no-mobile-v1.test.ts') ? [p] : [];
  });
}

describe('no /api/mobile/v1', () => {
  it('no file in web/src names it', () => {
    const hits = files(src).filter((f) => MOBILE.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('the bundled contract has no mobile path', () => {
    const yaml = readFileSync(resolve(src, '../../docs/founderos/openapi.yaml'), 'utf8');
    const paths = [...yaml.matchAll(/^ {2}(\/api\/[^:]+):$/gm)].map((m) => m[1]!);
    expect(paths.length).toBeGreaterThan(100);
    expect(paths.filter((p) => MOBILE.test(p))).toEqual([]);
  });
});
