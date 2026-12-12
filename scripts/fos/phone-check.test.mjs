// W14-23 and W14-32: phone-check against fakes only. A fake `tailscale` (it
// records every call and fails any that would change Tailscale's state), a
// fake lsof, a local HTTP server standing in for the Serve origin, and
// scratch env files with VAPID keys generated here, never committed. Also
// runs scripts/fos/push-env.sh, the mapping dev.sh does, on scratch files.
// Run: node --test scripts/fos/phone-check.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkKeys, checkPair, main, readOnlyTailscale } from './phone-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fos-phone-check-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const PASSWORD = 'Correct-Horse-Battery-phone-check';

function vapidPair() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { pub: ecdh.getPublicKey().toString('base64url'), priv: ecdh.getPrivateKey().toString('base64url') };
}

function write(file, text, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

/** A fake tailscale: prints $FAKE_TS_SERVE for serve status, $FAKE_TS_STATUS for status, logs argv. */
function fakeTailscale(dir) {
  const bin = path.join(dir, 'tailscale');
  write(
    bin,
    `#!/usr/bin/env bash
echo "$*" >> "${dir}/calls.log"
case "$1 $2" in
  "serve status"|"funnel status") cat "${dir}/serve.json" ;;
  "status --json") cat "${dir}/status.json" ;;
  "version "*|"version") echo 1.102.1 ;;
  *) echo "fake tailscale: state-changing command refused: $*" >&2; exit 99 ;;
esac
`,
    0o755,
  );
  return bin;
}

function fakeLsof(dir, lines) {
  const bin = path.join(dir, 'lsof');
  write(bin, `#!/usr/bin/env bash\nprintf '%s\\n' ${lines.map((l) => `'${l}'`).join(' ')}\n`, 0o755);
  return bin;
}

/** The Serve origin: the PWA files and upstream's double-submit CSRF. */
function origin({ allowOrigin = true } = {}) {
  const srv = http.createServer((req, res) => {
    const cookies = Object.fromEntries((req.headers.cookie ?? '').split(';').filter(Boolean).map((c) => c.trim().split('=')));
    if (req.url === '/manifest.webmanifest') {
      res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' });
      return res.end('{"name":"FounderOS"}');
    }
    if (req.url === '/sw.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' });
      return res.end('self.addEventListener("push", () => {});');
    }
    if (req.url === '/api/v1/auth/csrf') {
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'csrf_token=tok123; Path=/; Secure; SameSite=Strict' });
      return res.end('{"csrf_token":"tok123"}');
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const csrfOK = req.headers['x-csrf-token'] === 'tok123' && cookies.csrf_token === 'tok123' && allowOrigin;
      if (!csrfOK) {
        res.writeHead(403, { 'content-type': 'application/json' });
        return res.end('{"code":"csrf_invalid"}');
      }
      if (req.url === '/api/v1/auth/sign-in/email') {
        const b = JSON.parse(body || '{}');
        if (b.password !== PASSWORD) {
          res.writeHead(401);
          return res.end('{}');
        }
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'better-auth.session_token=s1; Path=/; HttpOnly' });
        return res.end('{"user":{}}');
      }
      if (req.url === '/api/v1/auth/sign-out' && cookies['better-auth.session_token'] === 's1') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{}');
      }
      res.writeHead(404);
      res.end();
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}

const serveCfg = (handlers, funnel = {}) =>
  JSON.stringify({
    TCP: { 443: { HTTPS: true } },
    Web: { 'brodys-mac.tail1234.ts.net:443': { Handlers: handlers } },
    AllowFunnel: funnel,
  });

async function scenario(name, { serve, lsof = ['p1', 'f3', 'n127.0.0.1:8870'], allowOrigin = true, creds = true }) {
  const dir = fs.mkdtempSync(path.join(tmp, `${name}-`));
  write(path.join(dir, 'serve.json'), serve);
  write(path.join(dir, 'status.json'), JSON.stringify({ Self: { DNSName: 'brodys-mac.tail1234.ts.net.' } }));
  const o = await origin({ allowOrigin });
  const lines = [];
  const env = {
    PATH: process.env.PATH,
    FOS_TAILSCALE_BIN: fakeTailscale(dir),
    FOS_LSOF_BIN: fakeLsof(dir, lsof),
    FOS_API_PORT: '8870',
    FOS_PHONE_ORIGIN: o.url,
    FOS_ENV_FILE: path.join(dir, '.env.fos'),
    FOS_BACKEND_ENV: path.join(dir, 'backend.env'),
    ...(creds ? { FOS_PHONE_CHECK_EMAIL: 'ada@example.com', FOS_PHONE_CHECK_PASSWORD: PASSWORD } : {}),
  };
  const code = await main([], env, (l) => lines.push(l));
  o.srv.close();
  const calls = fs.existsSync(path.join(dir, 'calls.log')) ? fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n') : [];
  return { code, out: lines.join('\n'), calls };
}

test('passes with one handler to the API, Funnel off, loopback, the PWA files and CSRF through Serve', async () => {
  const r = await scenario('good', { serve: serveCfg({ '/': { Proxy: 'http://127.0.0.1:8870' } }) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ok {3}Serve has exactly one handler/);
  assert.match(r.out, /ok {3}Funnel is off/);
  assert.match(r.out, /ok {3}a signed-in POST passes CSRF/);
  assert.ok(!r.out.includes(PASSWORD), 'printed the password');
  for (const c of r.calls) assert.ok(readOnlyTailscale(c.split(' ')), `ran tailscale ${c}`);
});

test('fails on a second handler, and says how to fix it', async () => {
  const r = await scenario('two', { serve: serveCfg({ '/': { Proxy: 'http://127.0.0.1:8870' }, '/canopy': { Proxy: 'http://127.0.0.1:9190' } }) });
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL Serve has exactly one handler.*tailscale serve reset/);
});

test('fails on a handler to another port', async () => {
  const r = await scenario('port', { serve: serveCfg({ '/': { Proxy: 'http://127.0.0.1:5300' } }) });
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL Serve has exactly one handler/);
});

test('fails when Funnel is on', async () => {
  const r = await scenario('funnel', { serve: serveCfg({ '/': { Proxy: 'http://127.0.0.1:8870' } }, { 'brodys-mac.tail1234.ts.net:443': true }) });
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL Funnel is off.*tailscale funnel reset/);
});

test('fails when the API also listens beyond loopback', async () => {
  const r = await scenario('open', { serve: serveCfg({ '/': { Proxy: 'http://127.0.0.1:8870' } }), lsof: ['p1', 'f3', 'n127.0.0.1:8870', 'n*:8870'] });
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL the API on :8870 listens on loopback only.*\*:8870/);
});

test('a CSRF refusal through Serve points at ALLOWED_ORIGINS', async () => {
  const r = await scenario('csrf', { serve: serveCfg({ '/': { Proxy: 'http://127.0.0.1:8870' } }), allowOrigin: false });
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL a signed-in POST passes CSRF.*ALLOWED_ORIGINS in \.env\.fos/);
});

test('without a sign-in the CSRF step fails and says what to set', async () => {
  const r = await scenario('nocreds', { serve: serveCfg({ '/': { Proxy: 'http://127.0.0.1:8870' } }), creds: false });
  assert.equal(r.code, 1);
  assert.match(r.out, /FOS_PHONE_CHECK_EMAIL/);
});

test('nothing served says the serve command to run', async () => {
  const r = await scenario('empty', { serve: '{}' });
  assert.equal(r.code, 1);
  assert.match(r.out, /tailscale serve --bg http:\/\/127\.0\.0\.1:8870/);
});

test('--dry-run runs nothing', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'dry-'));
  const lines = [];
  const code = await main(['--dry-run'], { FOS_TAILSCALE_BIN: fakeTailscale(dir), FOS_API_PORT: '8870' }, (l) => lines.push(l));
  assert.equal(code, 0);
  assert.equal(fs.existsSync(path.join(dir, 'calls.log')), false);
  assert.match(lines.join('\n'), /never runs tailscale serve <target>/);
});

test('--keys: mode 600, a valid P-256 pair, mapped into the backend .env by push-env.sh (dev.sh)', () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'keys-'));
  const fosEnv = path.join(dir, '.env.fos');
  const beEnv = path.join(dir, 'backend.env');
  const { pub, priv } = vapidPair();
  write(fosEnv, `OPTIMAL_BOOTSTRAP_KEY=oe_a_b\nFOS_PWA_PUSH_VAPID_PUBLIC_KEY=${pub}\nFOS_PWA_PUSH_VAPID_PRIVATE_KEY=${priv}\nFOS_PWA_PUSH_CONTACT=mailto:push@example.invalid\n`);
  write(beEnv, 'SERVER_PORT=8801\nVAPID_PUBLIC_KEY=stale\n');
  const env = { FOS_ENV_FILE: fosEnv, FOS_BACKEND_ENV: beEnv };
  assert.ok(checkKeys(env).some((r) => r.name.startsWith('dev.sh mapped') && !r.ok), 'mapped before the sync');
  const out = execFileSync('bash', [path.join(here, 'push-env.sh'), fosEnv, beEnv], { encoding: 'utf8' });
  assert.equal(out, '', 'push-env.sh printed something');
  const be = fs.readFileSync(beEnv, 'utf8');
  assert.match(be, new RegExp(`^VAPID_PUBLIC_KEY=${pub}$`, 'm'));
  assert.match(be, new RegExp(`^VAPID_PRIVATE_KEY=${priv}$`, 'm'));
  assert.match(be, /^VAPID_CONTACT=mailto:push@example\.invalid$/m);
  assert.match(be, /^SERVER_PORT=8801$/m);
  assert.equal((be.match(/^VAPID_PUBLIC_KEY=/gm) ?? []).length, 1);
  assert.equal(fs.statSync(beEnv).mode & 0o777, 0o600);
  const results = checkKeys(env);
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  assert.ok(!JSON.stringify(results).includes(priv), 'the private key reached the output');
  // Swapped keys, a loose file mode and missing keys each fail.
  assert.match(checkPair(priv, pub) ?? '', /swapped/);
  fs.chmodSync(fosEnv, 0o644);
  assert.ok(checkKeys(env).some((r) => r.name === '.env.fos is mode 600' && !r.ok));
  write(fosEnv, 'OPTIMAL_BOOTSTRAP_KEY=oe_a_b\n');
  assert.ok(checkKeys(env).some((r) => r.name === 'push keys are set' && !r.ok));
  // With no keys, push-env.sh writes nothing (push stays off).
  const before = fs.readFileSync(beEnv, 'utf8');
  execFileSync('bash', [path.join(here, 'push-env.sh'), fosEnv, beEnv]);
  assert.equal(fs.readFileSync(beEnv, 'utf8'), before);
});
