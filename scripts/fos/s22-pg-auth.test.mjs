// S-H-19 (SPEC D59, S Q-S-5): the dev Postgres cluster takes no `trust`
// login. node --test scripts/fos/s22-pg-auth.test.mjs
//
// Default: it starts its own scratch cluster (initdb with trust, the way
// scripts/dev-local.sh makes the dev one) on a free port in a temp folder
// (S22_PG_SCRATCH names the parent folder), runs the real move,
// scripts/fos/pg-scram, against it, and checks that pg_hba.conf has no trust
// rule, a passwordless loopback login as the migrator is refused (TCP and the
// socket), the password login works, the env file holds the password at 0600,
// no password is printed, a rerun changes nothing, a cluster that isn't on
// this machine is refused, and --rollback puts the old file back. The
// cluster is stopped and deleted at the end (S22_PG_KEEP=1 keeps it).
//
// Gate mode, read-only: S22_PG_DATA=<data dir> S22_PG_PORT=<port>
// [S22_PG_USER=postgres] checks an existing cluster instead: its pg_hba.conf
// has no trust rule and a passwordless loopback login is refused. Nothing is
// written to that cluster or its files.
//
// Skips, saying why, when initdb, pg_ctl or psql aren't installed
// (BUSINESSOS_PG_BIN, else Homebrew's postgresql@18, else PATH).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MOVE = path.join(ROOT, 'scripts/fos/pg-scram');
// Brody's running stack and the gate's own ports: never used here.
const RESERVED = new Set([5300, 5273, 8801, 4200, 25432, 26379, 25480]);

function pgBin() {
  const dirs = [process.env.BUSINESSOS_PG_BIN, '/opt/homebrew/opt/postgresql@18/bin'].filter(Boolean);
  for (const d of dirs) if (['initdb', 'pg_ctl', 'psql'].every((b) => fs.existsSync(path.join(d, b)))) return d;
  const r = spawnSync('sh', ['-c', 'command -v initdb'], { encoding: 'utf8' });
  const d = r.status === 0 ? path.dirname(r.stdout.trim()) : null;
  return d && ['pg_ctl', 'psql'].every((b) => fs.existsSync(path.join(d, b))) ? d : null;
}
const BIN = pgBin();
const NO_PG = BIN ? false : 'initdb, pg_ctl or psql not found (set BUSINESSOS_PG_BIN)';
const GATE = process.env.S22_PG_DATA && process.env.S22_PG_PORT ? { data: process.env.S22_PG_DATA, port: Number(process.env.S22_PG_PORT), user: process.env.S22_PG_USER || 'postgres' } : null;
const NO_PASSFILE = path.join(os.tmpdir(), `s22-pg-auth-no-passfile-${process.pid}`);

/** Rules in an hba file whose method is trust (the last field that isn't key=value). */
export function trustRules(text) {
  return text.split('\n').filter((raw) => {
    const f = raw.replace(/#.*/, '').trim().split(/\s+/).filter(Boolean);
    if (f.length === 0 || f[0].startsWith('include')) return false;
    const m = [...f].reverse().find((x) => !x.includes('='));
    return m === 'trust';
  });
}

/** psql with no password from anywhere: not the env, not ~/.pgpass. */
function passwordless(host, port, user) {
  const env = { ...process.env, PGPASSFILE: NO_PASSFILE, PGCONNECT_TIMEOUT: '5' };
  delete env.PGPASSWORD;
  const r = spawnSync(path.join(BIN, 'psql'), ['-X', '-qAt', '-h', host, '-p', String(port), '-U', user, '-d', 'postgres', '-c', 'SELECT 1'], { env, encoding: 'utf8' });
  return { ok: r.status === 0, err: r.stderr };
}

function withPassword(host, port, user, password, sql = 'SELECT session_user') {
  const env = { ...process.env, PGPASSFILE: NO_PASSFILE, PGPASSWORD: password, PGCONNECT_TIMEOUT: '5' };
  const r = spawnSync(path.join(BIN, 'psql'), ['-X', '-qAt', '-h', host, '-p', String(port), '-U', user, '-d', 'postgres', '-c', sql], { env, encoding: 'utf8' });
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr };
}

function move(envFile, ...args) {
  const r = spawnSync(MOVE, [...args, envFile], { env: { ...process.env, BUSINESSOS_PG_BIN: BIN, PGPASSWORD: '' }, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

async function freePort() {
  for (;;) {
    const s = net.createServer();
    await new Promise((res) => s.listen(0, '127.0.0.1', res));
    const { port } = s.address();
    await new Promise((res) => s.close(res));
    if (!RESERVED.has(port)) return port;
  }
}

const envValue = (file, key) => (fs.readFileSync(file, 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm')) ?? [])[1];
const passOf = (url) => decodeURIComponent(new URL(url).password);

if (GATE) {
  test('gate: the cluster has no trust rule and refuses a passwordless loopback login', { skip: NO_PG }, () => {
    const hba = process.env.S22_PG_HBA || path.join(GATE.data, 'pg_hba.conf');
    assert.deepEqual(trustRules(fs.readFileSync(hba, 'utf8')), [], `${hba} still has trust rules`);
    const r = passwordless('127.0.0.1', GATE.port, GATE.user);
    assert.equal(r.ok, false, `a passwordless login as ${GATE.user} on 127.0.0.1:${GATE.port} worked`);
  });
} else {
  const c = { base: '', data: '', port: 0, env: '', started: false };

  before(async () => {
    if (NO_PG) return;
    const parent = process.env.S22_PG_SCRATCH || os.tmpdir();
    fs.mkdirSync(parent, { recursive: true });
    c.base = fs.mkdtempSync(path.join(parent, 's22pg-'));
    c.data = path.join(c.base, 'data');
    c.port = await freePort();
    execFileSync(path.join(BIN, 'initdb'), ['-D', c.data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale', '--no-instructions'], { stdio: 'ignore' });
    execFileSync(path.join(BIN, 'pg_ctl'), ['-D', c.data, '-l', path.join(c.base, 'pg.log'), '-w', '-t', '60', '-o', `-p ${c.port} -k ${c.data} -c listen_addresses=127.0.0.1`, 'start'], { stdio: 'ignore' });
    c.started = true;
    // The roles db-roles makes, one still hashed with md5 (an older install),
    // and a login with no password at all.
    const sql = [
      "SET password_encryption = 'md5'",
      "CREATE ROLE bos_app LOGIN NOINHERIT PASSWORD 'bos0123456789abcdef'",
      "SET password_encryption = 'scram-sha-256'",
      "CREATE ROLE fos_app LOGIN NOINHERIT PASSWORD 'fos0123456789abcdef'",
      'CREATE ROLE canopy_app LOGIN',
    ];
    for (const s of sql) execFileSync(path.join(BIN, 'psql'), ['-X', '-q', '-h', '127.0.0.1', '-p', String(c.port), '-U', 'postgres', '-d', 'postgres', '-c', s], { stdio: 'ignore', env: { ...process.env, PGPASSFILE: NO_PASSFILE } });
    c.env = path.join(c.base, 'backend.env');
    const at = `127.0.0.1:${c.port}/postgres?sslmode=disable`;
    fs.writeFileSync(c.env, `# scratch\nMIGRATE_DATABASE_URL=postgres://postgres@${at}\nDATABASE_URL=postgres://bos_app:bos0123456789abcdef@${at}\nFOS_DATABASE_URL=postgres://fos_app:fos0123456789abcdef@${at}\nSECRET_KEY=keep-me\n`, { mode: 0o600 });
  });

  after(() => {
    if (c.started) spawnSync(path.join(BIN, 'pg_ctl'), ['-D', c.data, '-m', 'immediate', 'stop'], { stdio: 'ignore' });
    if (c.base && process.env.S22_PG_KEEP !== '1') fs.rmSync(c.base, { recursive: true, force: true });
  });

  test('the scratch cluster starts out trusting loopback (the dev cluster as dev-local.sh makes it)', { skip: NO_PG }, () => {
    assert.ok(trustRules(fs.readFileSync(path.join(c.data, 'pg_hba.conf'), 'utf8')).length > 0);
    assert.equal(passwordless('127.0.0.1', c.port, 'postgres').ok, true);
  });

  test('pg-scram moves it: no trust rule, passwordless refused, the password works, nothing printed', { skip: NO_PG }, () => {
    const r = move(c.env);
    assert.equal(r.status, 0, r.out);
    const hba = fs.readFileSync(path.join(c.data, 'pg_hba.conf'), 'utf8');
    assert.deepEqual(trustRules(hba), []);
    assert.match(hba, /scram-sha-256/);
    assert.ok(trustRules(fs.readFileSync(path.join(c.data, 'pg_hba.conf.fos-trust.bak'), 'utf8')).length > 0, 'the backup keeps the old rules');

    const url = envValue(c.env, 'MIGRATE_DATABASE_URL');
    const pw = passOf(url);
    assert.match(pw, /^[0-9a-f]{48}$/);
    assert.equal(fs.statSync(c.env).mode & 0o777, 0o600);
    assert.equal(envValue(c.env, 'SECRET_KEY'), 'keep-me', 'other keys untouched');
    for (const p of [pw, 'bos0123456789abcdef', 'fos0123456789abcdef']) assert.ok(!r.out.includes(p), 'a password was printed');

    const tcp = passwordless('127.0.0.1', c.port, 'postgres');
    assert.equal(tcp.ok, false, 'passwordless TCP login as the migrator worked');
    assert.match(tcp.err, /password/i);
    assert.equal(passwordless(c.data, c.port, 'postgres').ok, false, 'passwordless socket login worked');
    assert.equal(withPassword('127.0.0.1', c.port, 'postgres', 'wrong').ok, false);
    assert.equal(withPassword('127.0.0.1', c.port, 'postgres', pw).out, 'postgres');

    // The md5 role was re-hashed from its DSN and still logs in.
    assert.equal(withPassword('127.0.0.1', c.port, 'bos_app', 'bos0123456789abcdef').out, 'bos_app');
    assert.equal(withPassword('127.0.0.1', c.port, 'fos_app', 'fos0123456789abcdef').out, 'fos_app');
    const hashes = withPassword('127.0.0.1', c.port, 'postgres', pw, "SELECT string_agg(rolname || ':' || left(rolpassword, 13), ',' ORDER BY rolname) FROM pg_authid WHERE rolname IN ('postgres','bos_app','fos_app')").out;
    assert.equal(hashes, 'bos_app:SCRAM-SHA-256,fos_app:SCRAM-SHA-256,postgres:SCRAM-SHA-256');
    assert.equal(withPassword('127.0.0.1', c.port, 'postgres', pw, 'SHOW password_encryption').out, 'scram-sha-256');
    // A login with no password is named, so the owner knows it needs one.
    assert.match(r.out, /no password[^\n]*canopy_app/);
  });

  test('a rerun changes nothing, and --check passes', { skip: NO_PG }, () => {
    const envBefore = fs.readFileSync(c.env);
    const hbaBefore = fs.readFileSync(path.join(c.data, 'pg_hba.conf'));
    const r = move(c.env);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(fs.readFileSync(c.env), envBefore);
    assert.deepEqual(fs.readFileSync(path.join(c.data, 'pg_hba.conf')), hbaBefore);
    const chk = move(c.env, '--check');
    assert.equal(chk.status, 0, chk.out);
    assert.match(chk.out, /0 trust rule/);
    assert.match(chk.out, /passwordless login over 127\.0\.0\.1 is refused/);
  });

  test('a cluster that is not on this machine is refused, and nothing is written', { skip: NO_PG }, () => {
    const far = path.join(c.base, 'far.env');
    for (const url of ['postgres://postgres@10.1.2.3:5432/postgres', 'postgres://postgres@db.example.com/postgres', `postgres://postgres@127.0.0.1:${c.port}/postgres?host=10.1.2.3`]) {
      fs.writeFileSync(far, `MIGRATE_DATABASE_URL=${url}\n`, { mode: 0o600 });
      const before = fs.readFileSync(far);
      const r = move(far);
      assert.notEqual(r.status, 0, url);
      assert.match(r.out, /refusing/);
      assert.deepEqual(fs.readFileSync(far), before);
    }
  });

  test('--rollback puts the old hba file back (the documented way back)', { skip: NO_PG }, () => {
    const r = move(c.env, '--rollback');
    assert.equal(r.status, 0, r.out);
    assert.ok(trustRules(fs.readFileSync(path.join(c.data, 'pg_hba.conf'), 'utf8')).length > 0);
    assert.equal(passwordless('127.0.0.1', c.port, 'postgres').ok, true);
    const chk = move(c.env, '--check');
    assert.equal(chk.status, 1, 'check fails while trust is back');
    // And the move is repeatable after a rollback.
    const again = move(c.env);
    assert.equal(again.status, 0, again.out);
    assert.equal(passwordless('127.0.0.1', c.port, 'postgres').ok, false);
  });
}

test('trustRules reads the method field, not a word anywhere on the line', () => {
  const t = [
    '# local all all trust',
    'local   all   all                 trust',
    'host    all   trust 127.0.0.1/32  scram-sha-256',
    '  host  all   all   ::1/128       trust   # loopback',
    'host    all   all   10.0.0.0/8    ldap ldapserver=trust',
    'include_if_exists trust',
  ].join('\n');
  assert.deepEqual(trustRules(t).map((l) => l.trim().split(/\s+/)[0]), ['local', 'host']);
});
