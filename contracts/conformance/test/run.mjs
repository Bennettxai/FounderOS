#!/usr/bin/env node
// Runs the package's tests with node:test. Arguments filter by file name, so
// `npm test -- k9-fixtures` runs test/k9-fixtures.test.ts alone.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const filters = process.argv.slice(2);
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.test.ts'))
  .filter((f) => filters.length === 0 || filters.some((x) => f.includes(x)))
  .sort();
if (files.length === 0) {
  console.error(`no test file matches ${filters.join(', ')}`);
  process.exit(1);
}
const res = spawnSync(process.execPath, ['--test', ...files.map((f) => join(dir, f))], { stdio: 'inherit' });
process.exit(res.status ?? 1);
