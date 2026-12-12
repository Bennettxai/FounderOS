import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * W08-23: the 2.0 chrome is gone from modules/blueprint: the page header, the
 * 62vh box and the status-dot circle glyphs. This file names them, so it
 * skips itself.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const me = 'blueprint-guard.test.ts';
const files = readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile() && d.name !== me && /\.(tsx?|css)$/.test(d.name))
  .map((d) => join(d.parentPath, d.name));

const GONE = ['bp' + '-dot', 'h-[' + '62vh]', 'Page' + 'Header', 'Page' + 'Body', 'data-testid="bp-' + 'toolbar"'];

describe('the 2.0 Blueprint chrome is removed (W08-23)', () => {
  it('reads the module', () => expect(files.length).toBeGreaterThan(5));
  for (const needle of GONE) {
    it(`no ${needle}`, () => {
      const hits = files.filter((f) => readFileSync(f, 'utf8').includes(needle));
      expect(hits).toEqual([]);
    });
  }
});
