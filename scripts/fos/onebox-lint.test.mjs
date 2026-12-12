// node --test scripts/fos/onebox-lint.test.mjs (W15-07, W15-09 to W15-11,
// W15-15): the one-box recipe passes every rule, and each rule fails its own
// fixture in scripts/fos/testdata/onebox-lint/ (named <rule>[-case].<kind>),
// with no other rule firing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lintOnebox, lintComposeFiles, lintDockerfile, lintCaddyfile, lintDocEnv } from './onebox-lint.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const dir = path.join(root, 'deploy/onebox');
const fixtures = path.join(root, 'scripts/fos/testdata/onebox-lint');
const read = (p) => fs.readFileSync(p, 'utf8');
const real = {
  compose: read(path.join(dir, 'compose.yml')),
  loopback: read(path.join(dir, 'compose.loopback.yml')),
  dockerfile: read(path.join(dir, 'Dockerfile.api')),
  dockerignore: read(path.join(dir, 'Dockerfile.api.dockerignore')),
  gomod: read(path.join(root, 'desktop/backend-go/go.mod')),
  caddyfile: read(path.join(dir, 'Caddyfile')),
};

const RULES = [
  'only-proxy-publishes', 'images-pinned', 'no-secret-default', 'data-network-only', 'oe-no-ports',
  'api-production', 'api-hosted-bind', 'profiles-off-by-default', 'contentlab-profile-off-by-default',
  'healthchecks', 'env-file-outside-repo', 'go-builder-matches-toolchain', 'api-build-tag', 'non-root',
  'no-env-copied', 'caddy-validate', 'caddy-single-site', 'caddy-no-hsts', 'caddy-media-redacted', 'docs-env-real',
];

test('the recipe in deploy/onebox and docs/founderos/HOSTING*.md pass every rule (caddy validate included)', () => {
  for (const d of ['docs/founderos/HOSTING.md', 'docs/founderos/HOSTING-MIOSA.md']) assert.ok(fs.existsSync(path.join(root, d)), d);
  assert.deepEqual(lintOnebox(dir), []);
});

function lintFixture(file) {
  const text = read(path.join(fixtures, file));
  if (file.endsWith('.compose.yml')) return lintComposeFiles({ compose: text, loopback: real.loopback });
  if (file.endsWith('.loopback.yml')) return lintComposeFiles({ compose: real.compose, loopback: text });
  if (file.endsWith('.Dockerfile')) return lintDockerfile({ dockerfile: text, dockerignore: real.dockerignore, gomod: real.gomod });
  if (file.endsWith('.dockerignore')) return lintDockerfile({ dockerfile: real.dockerfile, dockerignore: text, gomod: real.gomod });
  if (file.endsWith('.Caddyfile')) return lintCaddyfile(text, { name: file });
  if (file.endsWith('.md')) return lintDocEnv(text, file);
  throw new Error(`unknown fixture kind: ${file}`);
}

const files = fs.readdirSync(fixtures).filter((f) => !f.startsWith('.')).sort();

test('every rule has at least one fixture', () => {
  const covered = new Set(files.map((f) => RULES.find((r) => f === r || f.startsWith(`${r}.`) || f.startsWith(`${r}-`))));
  for (const r of RULES) assert.ok(covered.has(r), `no fixture for ${r}`);
});

for (const file of files) {
  const rule = RULES.filter((r) => file.startsWith(`${r}.`) || file.startsWith(`${r}-`)).sort((a, b) => b.length - a.length)[0];
  test(`${file} fails ${rule} and nothing else`, () => {
    assert.ok(rule, `${file} names no rule`);
    const problems = lintFixture(file);
    assert.ok(problems.length > 0, `${file}: no problem found`);
    const other = problems.filter(([r]) => r !== rule);
    assert.deepEqual(other, [], `${file}: other rules fired`);
  });
}
