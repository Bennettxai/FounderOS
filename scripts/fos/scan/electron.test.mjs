// node --test scripts/fos/scan/electron.test.mjs: the CSV check that makes the
// electron scan rerun electronegativity when it writes a torn file. Both
// fixtures are real 1.10.3 outputs over desktop/src (2026-11-25).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { csvWhole, parseCsv } from './electron.mjs';

const read = (n) => parseCsv(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));

test('a whole CSV parses into findings and passes', () => {
  const rows = read('electronegativity-whole.csv');
  assert.equal(rows.length, 3);
  assert.equal(rows[1].issue, 'PROTOCOL_HANDLER_JS_CHECK');
  assert.equal(rows[1].sample, 'app.setAsDefaultProtocolClient("founderos", process.execPath, [');
  assert.ok(csvWhole(rows));
});

test('a torn CSV (first row overwritten mid-field) fails the check', () => {
  assert.equal(csvWhole(read('electronegativity-torn.csv')), false);
});
