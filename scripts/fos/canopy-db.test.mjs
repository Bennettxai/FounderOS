// Regression test for scripts/fos/canopy-db.sh's CANOPY_DB_PASSWORD step.
// node --test scripts/fos/canopy-db.test.mjs
//
// The bug: the password was set with `psql -v pw=... -c "ALTER ROLE ... PASSWORD :'pw'"`.
// psql doesn't interpolate variables inside -c, so the step failed, and the
// password sat in psql's argv (visible in ps). The fix reads it with \getenv
// from psql's environment and sends the SQL on stdin.
//
// It starts its own scratch cluster (initdb in a temp folder, on a free port;
// the dev cluster at 127.0.0.1:25432 is never touched). The superuser logs in
// by trust, every other role needs a scram-sha-256 password, so a wrong
// password is really refused. psql is wrapped by a shim (BUSINESSOS_PG_BIN)
// that records every argv, then runs the real psql.
//
// Skips, saying why, when initdb, pg_ctl, psql or the vector extension aren't
// installed (BUSINESSOS_PG_BIN, else Homebrew's postgresql@18, else PATH).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'scripts/fos/canopy-db.sh');
// The running dev stack's ports: never used here.
const RESERVED = new Set([5300, 5273, 8801, 4200, 25432, 26379, 25480]);
// Quote, space, double quote and $ in it: it must survive unquoted shell and SQL.
const PASSWORD = `Sup3r'Secret "pw" $1`;
const ROTATED = `Rotated'Secret "pw2" $2`;
const ROLE = 'canopy_app';
const DB = 'canopy';

function pgBin() {
  const dirs = [process.env.BUSINESSOS_PG_BIN, '/opt/homebrew/opt/postgresql@18/bin'].filter(Boolean);
  for (const d of dirs) if (['initdb', 'pg_ctl', 'psql'].every((b) => fs.existsSync(path.join(d, b)))) return d;
  const r = spawnSync('sh', ['-c', 'command -v initdb'], { encoding: 'utf8' });
  const d = r.status === 0 ? path.dirname(r.stdout.trim()) : null;
  return d && ['pg_ctl', 'psql'].every((b) => fs.existsSync(path.join(d, b))) ? d : null;
}
const BIN = pgBin();

function hasVector() {
  if (!BIN) return false;
  const r = spawnSync(path.join(BIN, 'pg_config'), ['--sharedir'], { encoding: 'utf8' });
  const dirs = [r.status === 0 ? r.stdout.trim() : null, path.resolve(BIN, '../../../share', path.basename(path.resolve(BIN, '..')))].filter(Boolean);
  return dirs.some((d) => fs.existsSync(path.join(d, 'extension', 'vector.control')));
}
const SKIP = !BIN ? 'initdb, pg_ctl or psql not found (set BUSINESSOS_PG_BIN)' : !hasVector() ? 'the vector extension is not installed for this Postgres' : false;
const NO_PASSFILE = path.join(os.tmpdir(), `canopy-db-test-no-passfile-${process.pid}`);

async function freePort() {
  for (;;) {
    const s = net.createServer();
    await new Promise((res) => s.listen(0, '127.0.0.1', res));
    const { port } = s.address();
    await new Promise((res) => s.close(res));
    if (!RESERVED.has(port)) return port;
  }
}

const c = { base: '', data: '', port: 0, shimDir: '', argvLog: '', started: false };

/** psql as the role, with a password from PGPASSWORD only. */
function loginAs(role, password, sql = 'SELECT session_user') {
  const env = { ...process.env, PGPASSFILE: NO_PASSFILE, PGPASSWORD: password, PGCONNECT_TIMEOUT: '5' };
  const r = spawnSync(path.join(BIN, 'psql'), ['-X', '-qAt', '-h', '127.0.0.1', '-p', String(c.port), '-U', role, '-d', DB, '-c', sql], { env, encoding: 'utf8' });
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr };
}

function canopyDb(password, ...args) {
  const env = {
    ...process.env,
    BUSINESSOS_PG_BIN: c.shimDir,
    CANOPY_PG_HOST: '127.0.0.1',
    CANOPY_PG_PORT: String(c.port),
    CANOPY_PG_SUPERUSER: 'postgres',
    CANOPY_DB_NAME: DB,
    CANOPY_DB_ROLE: ROLE,
    PGPASSFILE: NO_PASSFILE,
  };
  delete env.PGPASSWORD;
  if (password === undefined) delete env.CANOPY_DB_PASSWORD;
  else env.CANOPY_DB_PASSWORD = password;
  const r = spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const recordedArgv = () => (fs.existsSync(c.argvLog) ? fs.readFileSync(c.argvLog, 'utf8') : '');

before(async () => {
  if (SKIP) return;
  c.base = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-db-test-'));
  c.data = path.join(c.base, 'data');
  c.port = await freePort();
  execFileSync(path.join(BIN, 'initdb'), ['-D', c.data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale', '--no-instructions'], { stdio: 'ignore' });
  // The superuser by trust (the script's own login); every other role by password.
  fs.writeFileSync(
    path.join(c.data, 'pg_hba.conf'),
    ['local all postgres trust', 'host all postgres 127.0.0.1/32 trust', 'local all all scram-sha-256', 'host all all 127.0.0.1/32 scram-sha-256', ''].join('\n'),
  );
  execFileSync(path.join(BIN, 'pg_ctl'), ['-D', c.data, '-l', path.join(c.base, 'pg.log'), '-w', '-t', '60', '-o', `-p ${c.port} -k ${c.data} -c listen_addresses=127.0.0.1`, 'start'], { stdio: 'ignore' });
  c.started = true;

  // A psql shim: record argv (one line per call), then run the real psql.
  c.shimDir = path.join(c.base, 'shim');
  c.argvLog = path.join(c.base, 'psql-argv.log');
  fs.mkdirSync(c.shimDir);
  const shim = path.join(c.shimDir, 'psql');
  fs.writeFileSync(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${c.argvLog}'\nexec '${path.join(BIN, 'psql')}' "$@"\n`, { mode: 0o755 });
});

after(() => {
  if (c.started) spawnSync(path.join(BIN, 'pg_ctl'), ['-D', c.data, '-m', 'immediate', 'stop'], { stdio: 'ignore' });
  if (c.base && process.env.CANOPY_DB_TEST_KEEP !== '1') fs.rmSync(c.base, { recursive: true, force: true });
});

test('with CANOPY_DB_PASSWORD set it exits 0 and prints no password', { skip: SKIP }, () => {
  const r = canopyDb(PASSWORD);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /created role canopy_app/);
  assert.ok(!r.out.includes(PASSWORD), 'the password was printed');
});

test('the role then logs in with that password to its own database', { skip: SKIP }, () => {
  const r = loginAs(ROLE, PASSWORD, 'SELECT session_user || \'@\' || current_database()');
  assert.equal(r.ok, true, r.err);
  assert.equal(r.out, `${ROLE}@${DB}`);
});

test('a wrong password is refused', { skip: SKIP }, () => {
  for (const wrong of ['wrong', `${PASSWORD}x`, '']) {
    const r = loginAs(ROLE, wrong);
    assert.equal(r.ok, false, `login with ${JSON.stringify(wrong)} worked`);
    assert.match(r.err, /password/i);
  }
});

test('the password is in no psql argv (ps would show it)', { skip: SKIP }, () => {
  const argv = recordedArgv();
  assert.ok(argv.length > 0, 'the psql shim recorded nothing (is BUSINESSOS_PG_BIN honoured?)');
  assert.ok(!argv.includes(PASSWORD), 'the password is in a psql argument');
  assert.ok(!argv.includes('Secret'), 'part of the password is in a psql argument');
  assert.ok(!/(^|\s)pw=/.test(argv), 'a -v pw=... variable is on the command line');
});

test('a rerun with a new password rotates it: the new one works, the old one is refused', { skip: SKIP }, () => {
  const r = canopyDb(ROTATED);
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.out.includes(ROTATED), 'the password was printed');
  assert.equal(loginAs(ROLE, ROTATED).out, ROLE);
  assert.equal(loginAs(ROLE, PASSWORD).ok, false, 'the old password still works');
  assert.ok(!recordedArgv().includes(ROTATED), 'the new password is in a psql argument');
});

test('without CANOPY_DB_PASSWORD the existing password is left alone', { skip: SKIP }, () => {
  const r = canopyDb(undefined);
  assert.equal(r.status, 0, r.out);
  assert.equal(loginAs(ROLE, ROTATED).out, ROLE, 'the password was changed or cleared');
});
