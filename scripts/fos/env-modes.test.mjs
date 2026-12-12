// W01-SEC-15e: the env file mode check on fixtures (the gate's clean
// worktree has no real env files). Run: node --test scripts/fos/env-modes.test.mjs
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check, findEnvFiles, keyNames, report } from './env-modes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SECRET = 'sk_live_fixture_value_never_printed_0123456789';

function fixture(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'fos-env-modes-'));
  for (const [rel, { text, mode }] of Object.entries(files)) {
    const p = path.join(root, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, text);
    chmodSync(p, mode);
  }
  return root;
}

function run(root) {
  const out = [];
  const ok = report(root, check(root), (l) => out.push(l), (l) => out.push(l));
  return { ok, out: out.join('\n') };
}

test('a key-bearing .env wider than 0600 fails with the chmod, and the value is never printed', () => {
  const root = fixture({ 'services/lab/.env': { text: `PORT=3000\nSUPABASE_SERVICE_ROLE_KEY=${SECRET}\n`, mode: 0o644 } });
  try {
    const { ok, out } = run(root);
    assert.equal(ok, false);
    assert.match(out, /services\/lab\/\.env \(0644\) holds 1 key \(SUPABASE_SERVICE_ROLE_KEY\)/);
    assert.match(out, /chmod 600 /);
    assert.doesNotMatch(out, new RegExp(SECRET));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('0600 and 0400 pass; group-readable 0640 and world-readable 0604 fail', () => {
  const text = `DATABASE_URL=postgres://app:${SECRET}@127.0.0.1:5432/db\n`;
  const root = fixture({
    'a/.env': { text, mode: 0o600 },
    'b/.env.local': { text, mode: 0o400 },
    'c/.env.production': { text, mode: 0o640 },
    'd/.env': { text, mode: 0o604 },
  });
  try {
    const byDir = Object.fromEntries(check(root).map((r) => [path.relative(root, r.file).split(path.sep)[0], r.ok]));
    assert.deepEqual(byDir, { a: true, b: true, c: false, d: false });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('templates, files with no key, empty values and dependency folders are skipped', () => {
  const root = fixture({
    '.env.example': { text: `SECRET_KEY=${SECRET}\n`, mode: 0o644 },
    'web/.env.development.local': { text: 'VITE_PORT=5300\nFOS_WEB_MODE=build\n', mode: 0o644 },
    'x/.env': { text: 'SECRET_KEY=\nAPI_TOKEN=""\n# OPENAI_API_KEY=sk-commented\n', mode: 0o644 },
    'web/node_modules/pkg/.env': { text: `API_KEY=${SECRET}\n`, mode: 0o644 },
  });
  try {
    assert.deepEqual(check(root), []);
    assert.deepEqual(
      findEnvFiles(root).map((f) => path.relative(root, f)).sort(),
      ['web/.env.development.local', 'x/.env'],
    );
    assert.equal(run(root).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('key names: credential-shaped names and URLs carrying a password', () => {
  assert.deepEqual(
    keyNames(
      [
        'export OPENAI_API_KEY=sk-x',
        'REDIS_URL=redis://127.0.0.1:6379/0',
        'UPSTREAM=https://user:pw@example.com/x',
        'FOS_PASSWORD_HASH="$2a$10$abc"',
        'PORT=8801',
        'PUBLIC_URL=https://example.com',
        'TOKEN_TTL=',
      ].join('\n'),
    ),
    ['OPENAI_API_KEY', 'REDIS_URL', 'UPSTREAM', 'FOS_PASSWORD_HASH'],
  );
});

test('dev.sh runs the check before it starts anything', () => {
  const dev = readFileSync(path.join(here, 'dev.sh'), 'utf8');
  const start = dev.slice(dev.indexOf('fos_start() {'));
  const body = start.slice(0, start.indexOf('\n}\n'));
  assert.ok(body.includes('check_env_modes'), 'fos_start calls check_env_modes');
  for (const step of ['ensure_local_postgres', 'start_engine_fos', 'start_backend', 'start_web']) {
    assert.ok(body.indexOf('check_env_modes') < body.indexOf(step), `check_env_modes runs before ${step}`);
  }
  assert.match(dev, /check_env_modes\(\) \{[\s\S]*?env-modes\.mjs[\s\S]*?exit 1/);
});
