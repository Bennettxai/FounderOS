// ZAP baseline for security-scan (W01-SEC-15a, research 06 §5.3): a passive
// scan of a disposable FounderOS on loopback, the way zap-baseline.py scans
// (spider, passive rules, no attacks), without Docker.
//
// What runs, all on spare loopback ports and all thrown away after:
//   - a scratch Postgres cluster (initdb in a temp folder) with the three
//     logins from scripts/fos/db-roles, so nothing touches the dev cluster or
//     its roles;
//   - a throwaway Redis;
//   - the Go server built from this tree, in production mode with generated
//     keys and a clean environment (no .env is read: its working folder is
//     the temp folder);
//   - the web app as a production build. When the server serves it
//     (FOS_WEB_DIR, W15-04) the scan uses that one origin; until then
//     `vite preview` serves the build, as `make fos-app` does today;
//   - ZAP 2.17.0 as a headless daemon (-daemon -silent: no update checks or
//     call-home), driven through its API.
//   - W13-04: the BusinessOS desktop listener on the same server
//     (FOS_DESKTOP_DIR, FOS_DESKTOP_PORT; FOS_ZAP_DESKTOP_DIR reuses a build,
//     else frontend/ is built as `make fos-desktop` does, from a copy in the
//     temp folder so the checkout's own build and dev server are untouched),
//     and Canopy's /canopy/ SPA. A production server never serves Canopy
//     (W13-34, CR4), so a second server from the same build runs in local
//     mode on the same database (FOS_ZAP_LOCAL_PORT), with a per-scan
//     operator secret, the vendored SPA (services/canopy/desktop/build) and
//     the scan workspace's instance row pointing at a closed loopback port:
//     the static SPA is served by Go, so Canopy itself need not run.
// Traffic: the web build's pages, every GET path in the bundled contract
// (docs/founderos/openapi.yaml) signed out and then signed in as the first
// owner with a workspace, the auth endpoints, and ZAP's spider over the web
// origin; then the desktop listener's pages, assets and API paths, and ZAP's
// spider over it; then /canopy/ on both servers, the local one signed in as
// the install operator with the operator header (the SPA and every asset
// its index names). Every request goes through ZAP, which runs its passive
// rules on each response.
// Result: a High alert always fails. A Medium or Low alert fails unless its
// alertRef is on the allow list security-scan passes in, with a reason (an
// entry can be limited to some URLs). Informational alerts are listed. An
// allow entry that no longer matches fails, as the other scanners' do.
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// RFC 6238 TOTP (SHA-1, 30 s, 6 digits) for a base32 key, as an authenticator app computes it.
function totp(base32, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of base32.toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

export const ZAP_VERSION = '2.17.0';
const RISK = { High: 3, Medium: 2, Low: 1, Informational: 0 };
// Ports this scan must never take: Brody's running app and dev stack.
const RESERVED = new Set([5300, 5273, 8801, 4200, 25432, 26379, 43821]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

// request sends one HTTP request, directly or through ZAP's proxy (an
// absolute URI on the request line), and resolves with status, headers and
// up to 1 MiB of body. It never throws on a status; a timeout resolves with
// status 0.
function request(url, { method = 'GET', headers = {}, body, proxy, timeoutMs = 15000 } = {}) {
  const u = new URL(url);
  const opts = proxy
    ? { host: '127.0.0.1', port: proxy, method, path: u.href, headers: { Host: u.host, ...headers } }
    : { host: u.hostname, port: u.port, method, path: u.pathname + u.search, headers };
  return new Promise((resolve) => {
    const req = http.request(opts, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size <= 1 << 20) chunks.push(c);
        else res.destroy();
      });
      const done = () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.on('end', done);
      res.on('close', done);
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve({ status: 0, headers: {}, body: '' });
    });
    req.on('error', (e) => resolve({ status: 0, headers: {}, body: String(e.message) }));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function waitFor(what, fn, timeoutMs, proc) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (proc && proc.exitCode !== null) throw new Error(`${what}: the process exited (${proc.exitCode}) before it was ready`);
    if (await fn()) return;
    await sleep(1000);
  }
  throw new Error(`${what}: not ready after ${Math.round(timeoutMs / 1000)} s`);
}

function tail(file, n = 40) {
  try {
    return readFileSync(file, 'utf8').trim().split('\n').slice(-n).join('\n');
  } catch {
    return '';
  }
}

// assetPaths lists the same-origin paths an HTML page loads (src, href and
// import() of root-relative URLs under prefix), each once.
function assetPaths(html, prefix) {
  const out = new Set();
  for (const m of html.matchAll(/(?:src|href)=["'](\/[^"'#?]+)["']|import\(["'](\/[^"']+)["']\)/g)) {
    const p = m[1] || m[2];
    if (p.startsWith(prefix) && !p.startsWith('//')) out.add(p);
  }
  return [...out];
}

function cookieValue(setCookie, name) {
  for (const c of [].concat(setCookie || [])) {
    const m = c.match(new RegExp(`^${name}=([^;]*)`));
    if (m) return m[1];
  }
  return '';
}

// contractGets lists the bundled contract's GET paths with each {param}
// filled with a random UUID; streams are left out (an SSE response never
// ends, and its headers are the same middleware's).
function contractGets(root) {
  const yaml = (() => {
    for (const dir of ['web', 'desktop', '.']) {
      const p = path.join(root, dir, 'node_modules', 'js-yaml', 'index.js');
      if (existsSync(p)) return p;
    }
    throw new Error('js-yaml not found (cd web && npm ci)');
  })();
  return import(yaml).then(({ default: jsYaml }) => {
    const doc = jsYaml.load(readFileSync(path.join(root, 'docs/founderos/openapi.yaml'), 'utf8'));
    const all = Object.entries(doc.paths).filter(([, op]) => op.get).map(([p]) => p);
    const streams = all.filter((p) => /\/(stream|events)$/.test(p));
    const gets = all.filter((p) => !streams.includes(p)).map((p) => p.replace(/\{[^}]+\}/g, () => randomUUID()));
    return { gets, streams };
  });
}

export async function zapBaseline({ root, allow, env = process.env, log = console.log }) {
  const findings = [];
  const fail = (msg) => findings.push(msg);
  const port = (name, dflt) => Number(env[`FOS_ZAP_${name}_PORT`] || dflt);
  const ports = {
    api: port('API', 8897), web: port('WEB', 8896), zap: port('PROXY', 8898), pg: port('PG', 25497), redis: port('REDIS', 26397),
    desktop: port('DESKTOP', 8894), local: port('LOCAL', 8893), canopy: port('CANOPY', 8892),
  };
  for (const [name, p] of Object.entries(ports)) {
    if (RESERVED.has(p)) return [`port ${p} (${name}) is one of the dev stack's; pick another with FOS_ZAP_${name.toUpperCase()}_PORT`];
    if (!(await portFree(p))) return [`port ${p} (${name}) is in use; free it or set FOS_ZAP_${name.toUpperCase()}_PORT`];
  }

  // Tools.
  const zapHome = env.FOS_ZAP_HOME || path.join(os.homedir(), '.fos-tools', `ZAP_${ZAP_VERSION}`);
  if (!existsSync(path.join(zapHome, `zap-${ZAP_VERSION}.jar`))) {
    return [`ZAP ${ZAP_VERSION} not found at ${zapHome} (docs/founderos/SETUP.md, "Security scanners")`];
  }
  const javaHome = env.FOS_ZAP_JAVA_HOME || '/opt/homebrew/opt/openjdk@25';
  if (!existsSync(path.join(javaHome, 'bin', 'java'))) return [`Java not found at ${javaHome} (brew install openjdk@25, or set FOS_ZAP_JAVA_HOME)`];
  const pgBin = env.BUSINESSOS_PG_BIN || '/opt/homebrew/opt/postgresql@18/bin';
  if (!existsSync(path.join(pgBin, 'initdb'))) return [`Postgres binaries not found at ${pgBin} (set BUSINESSOS_PG_BIN)`];
  const redisServer = ['/opt/homebrew/bin/redis-server', '/usr/local/bin/redis-server'].find(existsSync)
    || spawnSync('sh', ['-c', 'command -v redis-server'], { encoding: 'utf8' }).stdout.trim();
  if (!redisServer) return ['redis-server not found (brew install redis)'];

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'fos-zap-'));
  const dirs = { bin: path.join(tmp, 'bin'), run: path.join(tmp, 'run'), home: path.join(tmp, 'home'), logs: path.join(tmp, 'logs'), pg: path.join(tmp, 'pg'), zap: path.join(tmp, 'zap-home') };
  for (const d of Object.values(dirs)) if (d !== dirs.pg) mkdirSync(d, { recursive: true });
  const procs = [];
  const spawnLogged = (name, cmd, args, opts) => {
    const out = openSync(path.join(dirs.logs, `${name}.log`), 'a');
    const p = spawn(cmd, args, { ...opts, stdio: ['ignore', out, out] });
    p.logFile = path.join(dirs.logs, `${name}.log`);
    p.name = name;
    procs.push(p);
    return p;
  };
  const run = (what, cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, ...opts });
    if (r.status !== 0) throw new Error(`${what} failed (${r.status ?? r.error?.code}): ${(r.stderr || r.stdout || '').trim().split('\n').slice(-12).join('\n')}`);
    return r.stdout;
  };
  let pgStarted = false;
  let keep = env.FOS_ZAP_KEEP === '1';
  const apiOrigin = `http://127.0.0.1:${ports.api}`;
  let webOrigin = `http://127.0.0.1:${ports.web}`;
  const desktopOrigin = `http://127.0.0.1:${ports.desktop}`;
  const localOrigin = `http://127.0.0.1:${ports.local}`;
  const canopySPA = path.join(root, 'services/canopy/desktop/build');
  const key = randomBytes(24).toString('hex');
  const zapApi = (p, params = {}) => {
    const q = new URLSearchParams({ apikey: key, ...params });
    return request(`http://127.0.0.1:${ports.zap}${p}?${q}`, { timeoutMs: 60000 });
  };

  try {
    // 1. Scratch Postgres with the three logins.
    log(`zap: scratch Postgres on 127.0.0.1:${ports.pg}`);
    run('initdb', path.join(pgBin, 'initdb'), ['-D', dirs.pg, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--no-instructions']);
    run('pg_ctl start', path.join(pgBin, 'pg_ctl'), ['-D', dirs.pg, '-l', path.join(dirs.logs, 'postgres.log'), '-w', '-t', '120', '-o', `-p ${ports.pg} -k ${tmp} -c listen_addresses=127.0.0.1 -c fsync=off -c full_page_writes=off -c synchronous_commit=off`, 'start']);
    pgStarted = true;
    const db = 'fos_p1sec_zap';
    run('createdb', path.join(pgBin, 'createdb'), ['-h', '127.0.0.1', '-p', String(ports.pg), '-U', 'postgres', db]);
    const envFile = path.join(tmp, 'backend.env');
    writeFileSync(envFile, `DATABASE_URL=postgres://postgres@127.0.0.1:${ports.pg}/${db}?sslmode=disable\n`, { mode: 0o600 });
    run('db-roles', path.join(root, 'scripts/fos/db-roles'), [envFile], { env: { ...env, BUSINESSOS_PG_BIN: pgBin } });
    const dsn = Object.fromEntries(readFileSync(envFile, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

    // 2. Redis.
    const redis = spawnLogged('redis', redisServer, ['--port', String(ports.redis), '--bind', '127.0.0.1', '--save', '', '--appendonly', 'no', '--dir', tmp]);
    await waitFor('redis', async () => {
      const s = net.connect(ports.redis, '127.0.0.1');
      return new Promise((r) => { s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
    }, 30000, redis);

    // 3. Builds: the server and the web app, from this tree.
    let serverBin = env.FOS_ZAP_SERVER_BIN;
    if (!serverBin) {
      log('zap: building the Go server');
      serverBin = path.join(dirs.bin, 'fos-server');
      run('go build', 'go', ['build', '-o', serverBin, './cmd/server'], { cwd: path.join(root, 'desktop/backend-go') });
    }
    let webDist = env.FOS_ZAP_WEB_DIST;
    if (!webDist) {
      log('zap: building the web app (production build)');
      webDist = path.join(tmp, 'web-dist');
      run('vite build', path.join(root, 'web/node_modules/.bin/vite'), ['build', '--outDir', webDist, '--emptyOutDir', '--logLevel', 'warn'], {
        cwd: path.join(root, 'web'),
        env: { ...env, VITE_FOS_API_URL: apiOrigin },
      });
    }

    // W13-04: the BusinessOS desktop's build, as make fos-desktop makes it.
    let desktopDir = env.FOS_ZAP_DESKTOP_DIR;
    if (!desktopDir) {
      log('zap: building the BusinessOS desktop (frontend/, in the temp folder)');
      const fe = path.join(tmp, 'frontend');
      const src = path.join(root, 'frontend');
      if (!existsSync(path.join(src, 'node_modules', '.bin', 'vite'))) throw new Error('frontend/ has no node_modules (cd frontend && npm ci), or set FOS_ZAP_DESKTOP_DIR to a desktop build');
      run('copy frontend', 'rsync', ['-a', '--exclude', 'node_modules', '--exclude', '.svelte-kit', '--exclude', 'build', '--exclude', '.env*', `${src}/`, `${fe}/`]);
      symlinkSync(path.join(src, 'node_modules'), path.join(fe, 'node_modules'));
      run('desktop build', path.join(fe, 'node_modules', '.bin', 'vite'), ['build', '--logLevel', 'warn'], {
        cwd: fe,
        env: { ...env, ELECTRON_BUILD: 'true', VITE_FOS_SAME_ORIGIN: '1' },
      });
      desktopDir = path.join(fe, 'build');
    }
    if (!existsSync(path.join(desktopDir, 'index.html'))) throw new Error(`no desktop build in ${desktopDir} (index.html)`);
    if (!existsSync(path.join(canopySPA, 'index.html'))) throw new Error(`no Canopy SPA build in ${canopySPA} (make fos-canopy-dev builds it)`);

    // 4. The server: production mode, generated keys, a clean environment.
    log(`zap: server on ${apiOrigin} (ENVIRONMENT=production)`);
    const hex = (n) => randomBytes(n).toString('hex');
    const serverEnv = {
      PATH: env.PATH,
      HOME: dirs.home,
      TMPDIR: tmp,
      ENVIRONMENT: 'production',
      SERVER_HOST: '127.0.0.1',
      SERVER_PORT: String(ports.api),
      MIGRATE_DATABASE_URL: dsn.MIGRATE_DATABASE_URL,
      DATABASE_URL: dsn.DATABASE_URL,
      FOS_DATABASE_URL: dsn.FOS_DATABASE_URL,
      REDIS_URL: `redis://127.0.0.1:${ports.redis}/0`,
      SECRET_KEY: hex(48),
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      REDIS_KEY_HMAC_SECRET: hex(32),
      INTERNAL_API_SECRET: hex(32),
      WEBHOOK_SIGNING_SECRET: hex(16),
      ALLOWED_ORIGINS: `${webOrigin},${apiOrigin},${desktopOrigin}`,
      // W15-18: production refuses http public URLs (hosting.CheckProduction),
      // because a hosted server sits behind its TLS proxy. These name a
      // hosted origin that's never contacted; the scan itself talks to the
      // server over loopback http.
      BASE_URL: 'https://fos-zap-scan.invalid',
      APP_URL: 'https://fos-zap-scan.invalid',
      ENABLE_LOCAL_MODELS: 'false',
      // The scan signs up and in with accounts, not as the local owner.
      FOS_SIGN_IN: '1',
      FOS_WEB_DIR: webDist,
      FOS_STORAGE_DIR: path.join(tmp, 'storage'),
      // W13-04: the desktop listener beside the API.
      FOS_DESKTOP_DIR: desktopDir,
      FOS_DESKTOP_PORT: String(ports.desktop),
      FOS_CANOPY_SPA_DIR: canopySPA,
    };
    const server = spawnLogged('server', serverBin, [], { cwd: dirs.run, env: serverEnv });
    try {
      await waitFor('server /health', async () => (await request(`${apiOrigin}/health`, { timeoutMs: 3000 })).status === 200, 300000, server);
      await waitFor('desktop listener', async () => (await request(`${desktopOrigin}/`, { headers: { Accept: 'text/html' }, timeoutMs: 3000 })).status === 200, 60000, server);
    } catch (e) {
      throw new Error(`${e.message}\n${tail(server.logFile)}`);
    }

    // 5. The web build: the server's own when it serves one (W15-04), else
    // vite preview of the same build.
    const index = await request(`${apiOrigin}/`, { headers: { Accept: 'text/html' } });
    const goServed = index.status === 200 && /id="root"/.test(index.body);
    if (goServed) {
      webOrigin = apiOrigin;
      log('zap: the server serves the web build (W15-04); one origin');
    } else {
      log(`zap: the server serves no web build yet; vite preview on ${webOrigin}`);
      const preview = spawnLogged('preview', path.join(root, 'web/node_modules/.bin/vite'), ['preview', '--outDir', webDist, '--port', String(ports.web), '--strictPort', '--host', '127.0.0.1'], {
        cwd: path.join(root, 'web'),
        env: { ...env, VITE_FOS_API_URL: apiOrigin },
      });
      await waitFor('vite preview', async () => (await request(`${webOrigin}/`, { timeoutMs: 3000 })).status === 200, 60000, preview);
    }

    // 6. ZAP.
    log(`zap: ZAP ${ZAP_VERSION} daemon on 127.0.0.1:${ports.zap}`);
    const zap = spawnLogged('zap', path.join(zapHome, 'zap.sh'), [
      '-daemon', '-silent', '-host', '127.0.0.1', '-port', String(ports.zap), '-dir', dirs.zap,
      '-config', `api.key=${key}`,
      '-config', 'api.addrs.addr.name=127.0.0.1', '-config', 'api.addrs.addr.regex=false',
    ], { cwd: tmp, env: { ...env, JAVA_HOME: javaHome, PATH: `${javaHome}/bin:${env.PATH}` } });
    await waitFor('ZAP', async () => {
      const r = await zapApi('/JSON/core/view/version/');
      return r.status === 200 && r.body.includes(ZAP_VERSION);
    }, 240000, zap);
    for (const [p, v] of [['/JSON/spider/action/setOptionMaxDuration/', { Integer: '2' }], ['/JSON/spider/action/setOptionPostForm/', { Boolean: 'false' }], ['/JSON/spider/action/setOptionProcessForm/', { Boolean: 'false' }], ['/JSON/pscan/action/setMaxAlertsPerRule/', { maxAlerts: '200' }]]) {
      const r = await zapApi(p, v);
      if (r.status !== 200) throw new Error(`ZAP ${p}: ${r.status} ${r.body.slice(0, 200)}`);
    }

    // 7. Traffic through ZAP.
    // Through ZAP, waiting out the server's rate limiter (429 with
    // retry_after) so a fast machine gets the same coverage as a slow one.
    let limited = 0;
    const via = async (url, opts = {}) => {
      for (let attempt = 0; ; attempt++) {
        const r = await request(url, { ...opts, proxy: ports.zap });
        if (r.status !== 429 || attempt >= 8) return r;
        limited++;
        let wait = 1;
        try { wait = Number(JSON.parse(r.body).retry_after) || Number(r.headers['retry-after']) || 1; } catch { wait = Number(r.headers['retry-after']) || 1; }
        await sleep(Math.min(wait, 10) * 1000 + 250);
      }
    };
    const { gets, streams } = await contractGets(root);
    let sent = 0;
    for (const p of ['/', '/sign-in', '/sign-up', '/welcome', '/connections', '/settings', '/robots.txt', '/favicon.ico', '/assets/', '/.env', '/.git/config', '/index.html']) {
      await via(`${webOrigin}${p}`, { headers: { Accept: 'text/html' } });
      sent++;
    }
    for (const p of ['/health', '/ready', '/health/detailed', '/api/v1/auth/csrf', '/api/v1/auth/session', '/api/v1/fos/system', '/api/', '/api/v1/', '/uploads/x', '/api/v1/sync/pull']) {
      await via(`${apiOrigin}${p}`, { headers: { Origin: webOrigin } });
      sent++;
    }
    for (const p of gets) {
      await via(`${apiOrigin}${p}`, { headers: { Origin: webOrigin, Accept: 'application/json' } });
      sent++;
    }
    log(`zap: ${sent} requests signed out (${gets.length} contract GET paths; ${streams.length} streams left out)`);

    // Sign up the first owner (the install's first account needs no invite),
    // make a workspace, and send the contract's GETs again as that user.
    const csrf = await via(`${apiOrigin}/api/v1/auth/csrf`, { headers: { Origin: webOrigin, Accept: 'application/json' } });
    const csrfToken = (() => { try { return JSON.parse(csrf.body).csrf_token || ''; } catch { return ''; } })() || cookieValue(csrf.headers['set-cookie'], 'csrf_token');
    if (!csrfToken) fail(`GET /api/v1/auth/csrf gave no token (${csrf.status}; cookies: ${[].concat(csrf.headers['set-cookie'] || []).map((c) => c.split('=')[0]).join(', ') || 'none'}; body ${csrf.body.slice(0, 120)})`);
    const base = { Origin: webOrigin, 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken, Cookie: `csrf_token=${csrfToken}` };
    const password = `Zap-${randomBytes(12).toString('hex')}`;
    const signUp = await via(`${apiOrigin}/api/v1/auth/sign-up/email`, { method: 'POST', headers: base, body: JSON.stringify({ email: 'zap-owner@example.invalid', password, name: 'ZAP Owner' }) });
    let session = '';
    for (const c of [].concat(signUp.headers['set-cookie'] || [])) {
      const m = c.match(/^([^=]+)=([^;]*)/);
      if (m && /session/i.test(m[1]) && m[2]) session = `${m[1]}=${m[2]}`;
    }
    if (!session) {
      const signIn = await via(`${apiOrigin}/api/v1/auth/sign-in/email`, { method: 'POST', headers: base, body: JSON.stringify({ email: 'zap-owner@example.invalid', password }) });
      for (const c of [].concat(signIn.headers['set-cookie'] || [])) {
        const m = c.match(/^([^=]+)=([^;]*)/);
        if (m && /session/i.test(m[1]) && m[2]) session = `${m[1]}=${m[2]}`;
      }
    }
    if (!session) {
      fail(`could not sign in the scan's owner (sign-up ${signUp.status}: ${signUp.body.slice(0, 200)}); the signed-in pass did not run`);
    } else {
      const authed = { ...base, Cookie: `${base.Cookie}; ${session}` };
      // W01-SEC-06b (D26): an owner sets up two-step sign-in before any
      // workspace route answers, so the signed-in pass reaches the routes.
      const begin = await via(`${apiOrigin}/api/v1/fos/account/mfa/totp`, { method: 'POST', headers: authed, body: '{}' });
      const secret = (() => { try { return JSON.parse(begin.body).secret || ''; } catch { return ''; } })();
      const confirm = secret ? await via(`${apiOrigin}/api/v1/fos/account/mfa/totp/confirm`, { method: 'POST', headers: authed, body: JSON.stringify({ code: totp(secret) }) }) : { status: 0, body: '' };
      if (confirm.status !== 200) fail(`could not set up two-step sign-in for the scan's owner (${begin.status}, ${confirm.status}: ${String(confirm.body || begin.body).slice(0, 200)})`);
      const ws = await via(`${apiOrigin}/api/v1/workspaces`, { method: 'POST', headers: authed, body: JSON.stringify({ name: 'ZAP scan', slug: `zap-${randomBytes(3).toString('hex')}` }) });
      let wsId = '';
      try {
        const j = JSON.parse(ws.body);
        wsId = j.id || j.workspace?.id || j.data?.id || '';
      } catch { /* reported below */ }
      if (!wsId) fail(`could not create the scan's workspace (${ws.status}: ${ws.body.slice(0, 200)})`);
      const signedIn = { Origin: webOrigin, Accept: 'application/json', Cookie: authed.Cookie, ...(wsId ? { 'X-Workspace-ID': wsId } : {}) };
      let ok = 0;
      for (const p of gets) {
        const r = await via(`${apiOrigin}${p}`, { headers: signedIn });
        if (r.status >= 200 && r.status < 300) ok++;
      }
      await via(`${apiOrigin}/api/v1/auth/session`, { headers: signedIn });
      log(`zap: ${gets.length} contract GET paths signed in (${ok} answered 2xx)`);

      // W13-04: the desktop listener (its static build, and the API paths it
      // hands to the same router), signed out and signed in.
      const desktopIndex = await via(`${desktopOrigin}/`, { headers: { Accept: 'text/html' } });
      if (desktopIndex.status !== 200) fail(`the desktop listener's / answered ${desktopIndex.status}`);
      const desktopPages = ['/', '/window', '/login', '/robots.txt', '/favicon.ico', '/index.html', '/.env', '/.git/config', '/_app/', ...assetPaths(desktopIndex.body, '/')];
      const desktopAPI = ['/health', '/ready', '/api/v1/auth/csrf', '/api/v1/auth/session', '/api/v1/fos/system', '/api/v1/fos/desktop/apps', '/api/v1/fos/local/operator', '/api/v1/workspaces', '/api/v1/', '/canopy/'];
      for (const p of desktopPages) await via(`${desktopOrigin}${p}`, { headers: { Accept: 'text/html' } });
      for (const p of desktopAPI) {
        await via(`${desktopOrigin}${p}`, { headers: { Origin: desktopOrigin, Accept: 'application/json' } });
        await via(`${desktopOrigin}${p}`, { headers: { ...signedIn, Origin: desktopOrigin } });
      }
      log(`zap: desktop listener on ${desktopOrigin}: ${desktopPages.length} pages and assets, ${desktopAPI.length} API paths signed out and in`);

      // W13-04: /canopy/ on the production server (never served: W13-34).
      for (const p of ['/canopy/', '/canopy/_app/immutable/x.js', '/canopy/api/v1/sessions']) {
        await via(`${apiOrigin}${p}`, { headers: { Accept: 'text/html' } });
        await via(`${apiOrigin}${p}`, { headers: { ...signedIn, Accept: 'text/html' } });
      }

      // W13-04: Canopy's SPA, on a local-mode server from the same build and
      // database, as the install operator (the scan's owner is the install's
      // first account) with this scan's operator secret.
      if (wsId) {
        const upstreamSha = (() => { try { return (readFileSync(path.join(root, 'services/canopy/UPSTREAM'), 'utf8').match(/\b[0-9a-f]{40}\b/) || [''])[0]; } catch { return ''; } })() || '0'.repeat(40);
        const ownerId = run('owner id', path.join(pgBin, 'psql'), ['-h', '127.0.0.1', '-p', String(ports.pg), '-U', 'postgres', '-d', db, '-At', '-c', `SELECT owner_id FROM workspaces WHERE id = '${wsId.replace(/[^0-9a-f-]/gi, '')}'`]).trim();
        run('canopy instance', path.join(pgBin, 'psql'), ['-h', '127.0.0.1', '-p', String(ports.pg), '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-c',
          `INSERT INTO fos_canopy_instances (workspace_id, mode, base_url, version, status, attached_by) VALUES ('${wsId.replace(/[^0-9a-f-]/gi, '')}', 'local', 'http://127.0.0.1:${ports.canopy}', '${upstreamSha}', 'ready', '${ownerId.replace(/'/g, '')}')`]);
        const operatorSecret = hex(32);
        const localEnv = {
          ...serverEnv,
          ENVIRONMENT: 'development',
          SERVER_PORT: String(ports.local),
          BASE_URL: localOrigin,
          APP_URL: localOrigin,
          ALLOWED_ORIGINS: localOrigin,
          FOS_OPERATOR_SECRET: operatorSecret,
          CANOPY_URL: `http://127.0.0.1:${ports.canopy}`,
          CANOPY_SHARED_SECRET: hex(32),
          FOS_CANOPY_SPA_DIR: canopySPA,
          FOS_STORAGE_DIR: path.join(tmp, 'storage-local'),
        };
        delete localEnv.FOS_WEB_DIR;
        delete localEnv.FOS_DESKTOP_DIR;
        delete localEnv.FOS_DESKTOP_PORT;
        const local = spawnLogged('server-local', serverBin, [], { cwd: dirs.run, env: localEnv });
        try {
          await waitFor('local-mode server /health', async () => (await request(`${localOrigin}/health`, { timeoutMs: 3000 })).status === 200, 300000, local);
        } catch (e) {
          throw new Error(`${e.message}\n${tail(local.logFile)}`);
        }
        const op = { ...signedIn, Origin: localOrigin, Accept: 'text/html', 'X-FOS-Operator': operatorSecret };
        delete op['X-Workspace-ID'];
        // Signed out, signed in without the operator header, then as the operator.
        await via(`${localOrigin}/canopy/`, { headers: { Accept: 'text/html' } });
        await via(`${localOrigin}/canopy/`, { headers: { ...signedIn, Accept: 'text/html' } });
        const enter = await via(`${localOrigin}/canopy/?ws=${wsId}`, { headers: op });
        const wsCookie = cookieValue(enter.headers['set-cookie'], 'fos_canopy_ws');
        if (enter.status !== 302 || !wsCookie) fail(`/canopy/?ws= as the operator answered ${enter.status} with no fos_canopy_ws cookie (${enter.body.slice(0, 160)})`);
        const opWs = { ...op, Cookie: `${op.Cookie}; fos_canopy_ws=${wsCookie}` };
        const spaIndex = await via(`${localOrigin}/canopy/`, { headers: opWs });
        if (spaIndex.status !== 200 || !/<title>Canopy<\/title>/.test(spaIndex.body)) fail(`Canopy's SPA answered ${spaIndex.status} for the operator (${spaIndex.body.slice(0, 160)})`);
        const spaPaths = ['/canopy/sessions', '/canopy/robots.txt', '/canopy/_app/', '/canopy/.env', ...assetPaths(spaIndex.body, '/canopy/')];
        for (const p of spaPaths) await via(`${localOrigin}${p}`, { headers: opWs });
        await via(`${localOrigin}/canopy/api/v1/sessions`, { headers: { ...opWs, Accept: 'application/json' } });
        log(`zap: Canopy's SPA on ${localOrigin}/canopy/ as the install operator: ${spaPaths.length + 1} paths and assets`);
      }
      await via(`${apiOrigin}/api/v1/auth/sign-out`, { method: 'POST', headers: { ...authed } });
    }

    // 8. Spider the web origin and the desktop listener, then wait for the passive rules.
    for (const origin of [webOrigin, desktopOrigin]) {
      const spider = await zapApi('/JSON/spider/action/scan/', { url: `${origin}/`, recurse: 'true', subtreeOnly: 'true' });
      const scanId = (() => { try { return JSON.parse(spider.body).scan; } catch { return ''; } })();
      if (!scanId && scanId !== '0') throw new Error(`ZAP spider did not start on ${origin}: ${spider.status} ${spider.body.slice(0, 200)}`);
      await waitFor(`ZAP spider on ${origin}`, async () => {
        const r = await zapApi('/JSON/spider/view/status/', { scanId });
        return JSON.parse(r.body || '{}').status === '100';
      }, 300000, zap);
    }
    await waitFor('ZAP passive scan', async () => {
      const r = await zapApi('/JSON/pscan/view/recordsToScan/');
      return JSON.parse(r.body || '{}').recordsToScan === '0';
    }, 300000, zap);
    const urls = JSON.parse((await zapApi('/JSON/core/view/numberOfMessages/', { baseurl: '' })).body || '{}').numberOfMessages;

    // 9. Alerts.
    const res = await zapApi('/JSON/alert/view/alerts/', { baseurl: '', start: '0', count: '100000' });
    const alerts = JSON.parse(res.body).alerts || [];
    const report = path.join(env.FOS_SCAN_OUT || path.join(root, '.run', 'security-scan'), 'zap-alerts.json');
    mkdirSync(path.dirname(report), { recursive: true });
    writeFileSync(report, JSON.stringify(alerts, null, 1));
    const byRef = new Map();
    for (const a of alerts) {
      const ref = a.alertRef || a.pluginId;
      const cur = byRef.get(ref) || { ref, name: a.alert || a.name, risk: a.risk, urls: new Set() };
      cur.urls.add(`${a.method || 'GET'} ${a.url}`);
      byRef.set(ref, cur);
    }
    const counts = { High: 0, Medium: 0, Low: 0, Informational: 0 };
    const allowedSeen = new Set();
    for (const a of [...byRef.values()].sort((x, y) => (RISK[y.risk] ?? 0) - (RISK[x.risk] ?? 0))) {
      counts[a.risk] = (counts[a.risk] || 0) + 1;
      const urlsList = [...a.urls];
      const sample = urlsList.slice(0, 3).join(', ') + (urlsList.length > 3 ? `, and ${urlsList.length - 3} more` : '');
      if (a.risk === 'High') {
        fail(`HIGH ${a.ref} ${a.name} on ${sample}`);
        continue;
      }
      if (a.risk === 'Informational') {
        log(`zap: info ${a.ref} ${a.name} (${urlsList.length})`);
        continue;
      }
      const entry = allow[a.ref];
      if (!entry) {
        fail(`${a.risk} ${a.ref} ${a.name} on ${sample} (not on ZAP_ALLOW)`);
        continue;
      }
      allowedSeen.add(a.ref);
      if (entry.only) {
        const outside = urlsList.filter((u) => !entry.only.test(u));
        if (outside.length) fail(`${a.risk} ${a.ref} ${a.name} outside its allowed URLs: ${outside.slice(0, 3).join(', ')}${outside.length > 3 ? ` and ${outside.length - 3} more` : ''}`);
      }
      log(`zap: allowed ${a.risk.toLowerCase()} ${a.ref} ${a.name} (${urlsList.length}): ${entry.reason.split('. ')[0]}`);
    }
    for (const ref of Object.keys(allow)) {
      if (!allowedSeen.has(ref)) fail(`${ref} (${allow[ref].name}) is on ZAP_ALLOW but ZAP no longer reports it; remove the entry`);
    }
    if (limited) log(`zap: waited out the rate limiter ${limited} time${limited === 1 ? '' : 's'} (429, retried)`);
    log(`zap: ${urls} messages scanned; alerts by rule: high ${counts.High}, medium ${counts.Medium}, low ${counts.Low}, informational ${counts.Informational}; report ${path.relative(root, report)}`);
    await zapApi('/JSON/core/action/shutdown/');
    await waitFor('ZAP shutdown', async () => zap.exitCode !== null, 60000).catch(() => {});
  } catch (e) {
    keep = true;
    fail(`${e.message}`);
    for (const p of procs) if (p.exitCode !== null && p.exitCode !== 0) fail(`${p.name} exited ${p.exitCode}; log ${p.logFile}`);
  } finally {
    for (const p of procs.reverse()) {
      if (p.exitCode === null) {
        p.kill('SIGTERM');
        for (let i = 0; i < 20 && p.exitCode === null; i++) await sleep(250);
        if (p.exitCode === null) p.kill('SIGKILL');
      }
    }
    if (pgStarted) spawnSync(path.join(pgBin, 'pg_ctl'), ['-D', dirs.pg, '-m', 'immediate', '-w', 'stop'], { encoding: 'utf8' });
    if (keep) log(`zap: kept ${tmp} (logs in logs/)`);
    else rmSync(tmp, { recursive: true, force: true });
  }
  return findings;
}
