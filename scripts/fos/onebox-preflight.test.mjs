// node --test scripts/fos/onebox-preflight.test.mjs (W15-16): the good
// fixture passes; each bad fixture in scripts/fos/testdata/onebox-preflight/
// fails its own rule (the file's name) and no other. Fixtures hold
// {{kind:n[:name]}} tokens, filled here with fresh random values, and are
// written to a temp file at mode 0600 (git keeps no modes), except where a
// fixture asks for another with a "# fixture-mode:" line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkEnv, checkEnvFile, parseEnv } from './onebox-preflight.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const fixtures = path.join(root, 'scripts/fos/testdata/onebox-preflight');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fos-preflight-test-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function fill(text) {
  const named = new Map();
  return text.replace(/\{\{(hex|b64|oe|age)(?::(\d+))?(?::([a-z]+))?\}\}/g, (_, kind, n, name) => {
    if (name && named.has(name)) return named.get(name);
    let v;
    if (kind === 'hex') v = randomBytes(Number(n)).toString('hex');
    else if (kind === 'b64') v = randomBytes(Number(n)).toString('base64');
    else if (kind === 'oe') v = `oe_${randomBytes(12).toString('hex')}_${randomBytes(24).toString('hex')}`;
    else v = `age1${[...randomBytes(58)].map((b) => BECH32[b % 32]).join('')}`;
    if (name) named.set(name, v);
    return v;
  });
}

function materialize(file) {
  const text = fill(fs.readFileSync(path.join(fixtures, file), 'utf8'));
  const mode = Number.parseInt((text.match(/^# fixture-mode: (0[0-7]{3})$/m) || [, '0600'])[1], 8);
  const out = path.join(tmp, file);
  fs.writeFileSync(out, text);
  fs.chmodSync(out, mode);
  return out;
}

test('the good fixture passes', () => {
  assert.deepEqual(checkEnvFile(materialize('good.env')), []);
});

test('the good fixture through the CLI: exit 0, and no value is printed', () => {
  const f = materialize('good.env');
  const r = spawnSync(path.join(root, 'scripts/fos/onebox-preflight'), [f], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const values = [...parseEnv(fs.readFileSync(f, 'utf8')).values.values()].filter((v) => v.length >= 16);
  for (const v of values) assert.ok(!r.stdout.includes(v) && !r.stderr.includes(v));
});

const bad = fs.readdirSync(fixtures).filter((f) => f.endsWith('.env') && f !== 'good.env').sort();
const RULES = ['mode', 'parse', 'keys', 'placeholder', 'https', 'origins', 'signup', 'fakes', 'miosa-upstream', 'container-manager', 'dsn', 'storage', 'backup', 'profile'];

test('every rule has a fixture', () => {
  assert.deepEqual(bad.map((f) => f.replace(/\.env$/, '')).sort(), [...RULES].sort());
});

for (const file of bad) {
  const rule = file.replace(/\.env$/, '');
  test(`${file} fails ${rule} and nothing else`, () => {
    const f = materialize(file);
    const problems = checkEnvFile(f);
    assert.ok(problems.length > 0, `${file}: passed`);
    assert.deepEqual(problems.filter(([r]) => r !== rule), [], `${file}: other rules fired`);
    const values = [...parseEnv(fs.readFileSync(f, 'utf8')).values.values()].filter((v) => v.length >= 16);
    for (const [, msg] of problems) for (const v of values) assert.ok(!msg.includes(v), `${file}: a message prints a value`);
    const r = spawnSync(path.join(root, 'scripts/fos/onebox-preflight'), [f], { encoding: 'utf8' });
    assert.equal(r.status, 1, `${file}: the CLI exited ${r.status}`);
  });
}

test('--loopback allows 127.0.0.1 with a port and FOS_TLS=internal, and only then', () => {
  const text = fill(fs.readFileSync(path.join(fixtures, 'good.env'), 'utf8'))
    .replaceAll('https://app.example.test', 'https://127.0.0.1:9443')
    .replace('FOS_DOMAIN=app.example.test', 'FOS_DOMAIN=127.0.0.1')
    .replace('FOS_TLS=ops@example.test', 'FOS_TLS=internal')
    .replace('FOS_S3_ENDPOINT=https://bucket-host.example.test', 'FOS_S3_ENDPOINT=http://127.0.0.1:9305');
  assert.deepEqual(checkEnv(text, { loopback: true }), []);
  const rules = new Set(checkEnv(text).map(([r]) => r));
  assert.deepEqual([...rules].sort(), ['https', 'storage']);
});
