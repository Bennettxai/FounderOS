// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SchemaRegistry } from '../../../contracts/conformance/src/registry';

/**
 * P-01 (web side): every checked-in manifest validates against the contract
 * itself, contracts/modules/manifest.json, with the conformance runner's
 * own Ajv 2020-12 registry (the Go registry mirrors these rules by hand and
 * is held to the same fixtures). The served list shape validates too.
 */
const DIR = join(__dirname, '../../../desktop/backend-go/internal/founderos/modules/manifests');
const reg = new SchemaRegistry();

describe('P-01: the 15 manifests against contracts/modules/manifest.json', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
  const docs = files.map((f) => JSON.parse(readFileSync(join(DIR, f), 'utf8')) as Record<string, unknown>);

  it('there are 15', () => expect(files).toHaveLength(15));

  for (const [i, f] of files.entries()) {
    it(`${f} validates (x_fos included, and as served)`, () => {
      const v = reg.validate('modules/manifest.json', docs[i]);
      expect(v.issues).toEqual([]);
      const { x_fos: _x, ...served } = docs[i];
      expect(reg.validate('modules/manifest.json', served).ok).toBe(true);
    });
  }

  it('the served list validates as $defs/list', () => {
    const modules = docs.map(({ x_fos: _x, ...m }) => m);
    expect(reg.validate('modules/manifest.json#/$defs/list', { v: 1.1, modules }).issues).toEqual([]);
  });
});
