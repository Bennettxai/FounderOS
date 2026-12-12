// node --test scripts/fos/compose-lint.test.mjs (W01-SEC-02c): the lint
// passes on both compose files and fails each fixture on its own rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lintCompose } from './compose-lint.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const fixtures = path.join(root, 'scripts/fos/testdata/compose-lint');
const read = (p) => fs.readFileSync(p, 'utf8');

test('both compose files pass', () => {
  for (const f of ['docker-compose.yml', 'docker-compose.production.yml']) {
    assert.deepEqual(lintCompose(read(path.join(root, f)), f), [], f);
  }
});

test('the good fixture passes', () => {
  assert.deepEqual(lintCompose(read(path.join(fixtures, 'good.yml')), 'good.yml'), []);
});

for (const [file, rule] of [
  ['bad-port.yml', /isn't bound to 127\.0\.0\.1/],
  ['bad-port-long.yml', /isn't bound to 127\.0\.0\.1 \(host_ip\)/],
  ['bad-default-password.yml', /POSTGRES_PASSWORD:-\.\.\.\} gives a secret a default/],
  ['bad-default-in-url.yml', /POSTGRES_PASSWORD:-\.\.\.\} gives a secret a default/],
  ['bad-literal-secret.yml', /TOKEN_ENCRYPTION_KEY is a literal secret/],
]) {
  test(`${file} fails`, () => {
    const problems = lintCompose(read(path.join(fixtures, file)), file);
    assert.equal(problems.length, 1, `${file}: ${problems.join('; ')}`);
    assert.match(problems[0], rule);
  });
}
