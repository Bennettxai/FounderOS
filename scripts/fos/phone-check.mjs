// make fos-phone-check (W14-32, docs/founderos/PHONE.md): checks that Brody's
// phone can reach FounderOS on his Mac through Tailscale Serve, safely.
//
//   scripts/fos/phone-check            the Serve checks below
//   scripts/fos/phone-check --keys     the Web Push keys only (W14-23)
//   scripts/fos/phone-check --dry-run  print what would run; run nothing
//
// The Serve checks:
//   1. the API listens on loopback only (lsof);
//   2. `tailscale serve status --json` has exactly one handler, proxying to
//      http://127.0.0.1:<API port>;
//   3. Funnel is off (no AllowFunnel entry is true);
//   4. /manifest.webmanifest and /sw.js answer over the ts.net name with
//      their own types, sw.js with Cache-Control: no-cache;
//   5. a signed-in POST passes CSRF through Serve: sign in and sign out with
//      FOS_PHONE_CHECK_EMAIL and FOS_PHONE_CHECK_PASSWORD (the check's own
//      session; nothing else is written).
//
// It only reads Tailscale's state: it never runs `tailscale serve <target>`,
// `serve reset`, `funnel` or `up`. Keys and the password are never printed.
//
// Overrides (the tests use them; Brody needs none):
//   FOS_TAILSCALE_BIN   the tailscale CLI (default: tailscale on PATH)
//   FOS_LSOF_BIN        lsof (default /usr/sbin/lsof)
//   FOS_ENV_FILE        .env.fos (default <repo>/.env.fos)
//   FOS_BACKEND_ENV     the backend .env (default <repo>/desktop/backend-go/.env)
//   FOS_API_PORT        the API port (default SERVER_PORT in the backend .env, else 8801)
//   FOS_PHONE_ORIGIN    the origin to probe (default https://<ts.net name>)
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Reads KEY=value lines (no expansion). */
export function readEnv(file) {
  const out = {};
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

function b64url(s) {
  return Buffer.from(String(s).replace(/=+$/, ''), 'base64url');
}

/** A valid P-256 VAPID pair: the private scalar derives the public point. */
export function checkPair(pub, priv) {
  const p = b64url(pub);
  const k = b64url(priv);
  if (p.length !== 65 || p[0] !== 4) return 'the public key is not a 65-byte uncompressed P-256 point (are the keys swapped?)';
  if (k.length !== 32) return 'the private key is not a 32-byte P-256 scalar';
  try {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(k);
    if (!ecdh.getPublicKey().equals(p)) return 'the private key does not match the public key';
  } catch (e) {
    return `the private key is not a P-256 key (${e.message})`;
  }
  return null;
}

function mode(file) {
  try {
    return fs.statSync(file).mode & 0o777;
  } catch {
    return null;
  }
}

function paths(env) {
  return {
    fosEnv: env.FOS_ENV_FILE || path.join(ROOT, '.env.fos'),
    beEnv: env.FOS_BACKEND_ENV || path.join(ROOT, 'desktop/backend-go/.env'),
  };
}

/** W14-23: the push keys in .env.fos (600, a valid pair) and mapped into the backend .env (600). */
export function checkKeys(env = process.env) {
  const { fosEnv, beEnv } = paths(env);
  const results = [];
  const add = (name, ok, detail) => results.push({ name, ok, detail });
  const fos = readEnv(fosEnv);
  const be = readEnv(beEnv);
  const m = mode(fosEnv);
  add('.env.fos is mode 600', m === 0o600, m === null ? `${fosEnv} does not exist; run make fos-push-keys CONTACT=mailto:you@example.com` : `mode ${m.toString(8)}`);
  const pub = fos.FOS_PWA_PUSH_VAPID_PUBLIC_KEY;
  const priv = fos.FOS_PWA_PUSH_VAPID_PRIVATE_KEY;
  if (!pub || !priv) {
    add('push keys are set', false, 'no FOS_PWA_PUSH_VAPID_* in .env.fos: run make fos-push-keys CONTACT=mailto:you@example.com');
  } else {
    const bad = checkPair(pub, priv);
    add('push keys are a valid P-256 pair', !bad, bad ?? `public key ${pub}`);
  }
  const contact = fos.FOS_PWA_PUSH_CONTACT ?? '';
  add('push contact is a mailto: or https: address', /^(mailto:.+|https:\/\/.+)$/.test(contact), contact ? contact : 'FOS_PWA_PUSH_CONTACT is unset');
  const bm = mode(beEnv);
  add('the backend .env is mode 600', bm === 0o600, bm === null ? `${beEnv} does not exist; start the stack once (make fos-app)` : `mode ${bm.toString(8)}`);
  const mapped = pub && priv && be.VAPID_PUBLIC_KEY === pub && be.VAPID_PRIVATE_KEY === priv && (be.VAPID_CONTACT ?? '') === contact;
  add('dev.sh mapped them into the backend as VAPID_*', Boolean(mapped), mapped ? beEnv : `restart the stack (make fos-app) so scripts/fos/dev.sh copies them into ${beEnv}`);
  return results;
}

function run(bin, args, env) {
  return execFileSync(bin, args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 });
}

/** Commands that change Tailscale's state; the check refuses to run them. */
export function readOnlyTailscale(args) {
  const [a, b] = args;
  if (a === 'version') return true;
  if (a === 'status') return true;
  if ((a === 'serve' || a === 'funnel') && b === 'status') return true;
  return false;
}

function tailscale(env, args) {
  if (!readOnlyTailscale(args)) throw new Error(`refusing to run tailscale ${args.join(' ')} (it changes Tailscale's state)`);
  return run(env.FOS_TAILSCALE_BIN || 'tailscale', args, env);
}

/** The handlers in a ServeConfig (ipn.ServeConfig JSON), with their host. */
export function serveHandlers(cfg) {
  const out = [];
  for (const [hostPort, web] of Object.entries(cfg?.Web ?? {})) {
    for (const [mount, h] of Object.entries(web?.Handlers ?? {})) out.push({ hostPort, mount, ...h });
  }
  return out;
}

function apiPort(env) {
  if (env.FOS_API_PORT) return Number(env.FOS_API_PORT);
  const be = readEnv(paths(env).beEnv);
  return Number(be.SERVER_PORT || 8801);
}

/** lsof -F output: every listening address for port. */
export function listeners(lsofOut) {
  return lsofOut
    .split('\n')
    .filter((l) => l.startsWith('n'))
    .map((l) => l.slice(1));
}

const LOOPBACK = /^(127\.0\.0\.1|\[::1\]|localhost):\d+$/;

async function probe(url, init) {
  const res = await fetch(url, { redirect: 'manual', ...init });
  const body = await res.text();
  return { res, body };
}

/** A Set-Cookie list folded into a Cookie header (name=value only). */
function cookieJar() {
  const jar = new Map();
  return {
    take(res) {
      for (const c of res.headers.getSetCookie?.() ?? []) {
        const [pair] = c.split(';');
        const i = pair.indexOf('=');
        if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
    },
    header() {
      return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    get(k) {
      return jar.get(k);
    },
  };
}

/** The Serve checks (1 to 5). */
export async function checkServe(env = process.env) {
  const results = [];
  const add = (name, ok, detail) => results.push({ name, ok, detail });
  const port = apiPort(env);

  // 1. Loopback only.
  try {
    const out = run(env.FOS_LSOF_BIN || '/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fn'], env);
    const addrs = listeners(out);
    const open = addrs.filter((a) => !LOOPBACK.test(a));
    add(`the API on :${port} listens on loopback only`, addrs.length > 0 && open.length === 0, addrs.length === 0 ? `nothing listens on :${port}; start the stack (make fos-app)` : open.length ? `also listening on ${open.join(', ')}: unset SERVER_HOST` : addrs.join(', '));
  } catch (e) {
    add(`the API on :${port} listens on loopback only`, false, `nothing listens on :${port} (${e.message.split('\n')[0]}); start the stack (make fos-app)`);
  }

  // 2 and 3. Serve and Funnel.
  let cfg = null;
  try {
    const raw = tailscale(env, ['serve', 'status', '--json']).trim();
    cfg = raw ? JSON.parse(raw) : {};
  } catch (e) {
    add('tailscale serve status', false, `could not read it (${e.message.split('\n')[0]}); is Tailscale installed and signed in?`);
  }
  let host = null;
  if (cfg) {
    const hs = serveHandlers(cfg);
    const want = new Set([`http://127.0.0.1:${port}`, `127.0.0.1:${port}`, `http://localhost:${port}`, `localhost:${port}`, String(port)]);
    const one = hs.length === 1 && hs[0].mount === '/' && want.has(String(hs[0].Proxy ?? '').replace(/\/$/, ''));
    add(
      'Serve has exactly one handler, to the API',
      one,
      hs.length === 0
        ? `nothing is served; run: tailscale serve --bg http://127.0.0.1:${port}`
        : hs.map((h) => `${h.hostPort}${h.mount} -> ${h.Proxy ?? h.Path ?? h.Text ?? '?'}`).join('; ') + (one ? '' : `; it must be only / -> http://127.0.0.1:${port} (tailscale serve reset, then serve again)`),
    );
    const tcp = Object.entries(cfg.TCP ?? {});
    const plain = tcp.filter(([, v]) => !v?.HTTPS && !v?.HTTP);
    add('Serve forwards no raw TCP port', plain.length === 0, plain.length ? `raw TCP on ${plain.map(([p]) => p).join(', ')}` : 'none');
    const funnel = Object.entries(cfg.AllowFunnel ?? {}).filter(([, on]) => on);
    add('Funnel is off', funnel.length === 0, funnel.length ? `public on ${funnel.map(([h]) => h).join(', ')}: run tailscale funnel reset` : 'off');
    if (hs.length) host = hs[0].hostPort.replace(/:443$/, '');
  }
  if (!host) {
    try {
      const st = JSON.parse(tailscale(env, ['status', '--json']));
      host = String(st?.Self?.DNSName ?? '').replace(/\.$/, '') || null;
    } catch {
      host = null;
    }
  }
  const origin = env.FOS_PHONE_ORIGIN || (host ? `https://${host}` : null);
  if (!origin) {
    add('the ts.net name is known', false, 'no Serve handler and no MagicDNS name; turn on MagicDNS and HTTPS certificates in the tailnet admin console');
    return results;
  }

  // 4. The PWA files over the ts.net name.
  for (const [file, type, cache] of [
    ['/manifest.webmanifest', /^application\/manifest\+json/, null],
    ['/sw.js', /^(text|application)\/javascript/, /no-cache/],
  ]) {
    try {
      const { res } = await probe(origin + file);
      const ct = res.headers.get('content-type') ?? '';
      const cc = res.headers.get('cache-control') ?? '';
      const ok = res.status === 200 && type.test(ct) && (!cache || cache.test(cc));
      add(`${file} answers over ${origin}`, ok, `${res.status} ${ct}${cache ? `; cache-control ${cc || 'none'}` : ''}${ok ? '' : res.status === 404 ? ': is make fos-app serving a build with the PWA (W14)?' : ''}`);
    } catch (e) {
      add(`${file} answers over ${origin}`, false, `${e.message}: is the phone's Tailscale on, and HTTPS certificates on in the admin console?`);
    }
  }

  // 5. A signed-in POST through Serve passes CSRF.
  const email = env.FOS_PHONE_CHECK_EMAIL;
  const password = env.FOS_PHONE_CHECK_PASSWORD;
  if (!email || !password) {
    add('a signed-in POST passes CSRF through Serve', false, 'set FOS_PHONE_CHECK_EMAIL and FOS_PHONE_CHECK_PASSWORD (your FounderOS sign-in) and rerun');
    return results;
  }
  try {
    const jar = cookieJar();
    const c = await probe(`${origin}/api/v1/auth/csrf`);
    jar.take(c.res);
    const token = (() => {
      try {
        return JSON.parse(c.body).csrf_token;
      } catch {
        return null;
      }
    })() ?? jar.get('csrf_token');
    const headers = () => ({ 'content-type': 'application/json', origin, 'x-csrf-token': token ?? '', cookie: jar.header() });
    const s = await probe(`${origin}/api/v1/auth/sign-in/email`, { method: 'POST', headers: headers(), body: JSON.stringify({ email, password }) });
    jar.take(s.res);
    if (s.res.status === 401) {
      add('a signed-in POST passes CSRF through Serve', false, 'sign-in refused: check FOS_PHONE_CHECK_EMAIL and FOS_PHONE_CHECK_PASSWORD');
      return results;
    }
    const out = await probe(`${origin}/api/v1/auth/sign-out`, { method: 'POST', headers: headers(), body: '{}' });
    const ok = s.res.status === 200 && out.res.status === 200;
    const csrfRefused = [s, out].some((r) => r.res.status === 403);
    add(
      'a signed-in POST passes CSRF through Serve',
      ok,
      ok ? 'signed in and out with the check\'s own session' : `sign-in ${s.res.status}, sign-out ${out.res.status}${csrfRefused ? `: add ${origin} to ALLOWED_ORIGINS in .env.fos, restart the stack and rerun` : ''}`,
    );
  } catch (e) {
    add('a signed-in POST passes CSRF through Serve', false, e.message);
  }
  return results;
}

function print(results, log) {
  for (const r of results) log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` (${r.detail})` : ''}`);
  return results.every((r) => r.ok);
}

export async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  if (argv.includes('--dry-run')) {
    const { fosEnv, beEnv } = paths(env);
    const port = apiPort(env);
    log('phone-check --dry-run: nothing runs. It would:');
    log(`  read ${fosEnv} and ${beEnv} (modes, push keys; keys are never printed)`);
    log(`  run ${env.FOS_LSOF_BIN || '/usr/sbin/lsof'} -nP -iTCP:${port} -sTCP:LISTEN -Fn`);
    log(`  run ${env.FOS_TAILSCALE_BIN || 'tailscale'} serve status --json  (read only)`);
    log(`  run ${env.FOS_TAILSCALE_BIN || 'tailscale'} status --json  (read only, for the ts.net name)`);
    log('  GET https://<ts.net name>/manifest.webmanifest and /sw.js');
    log('  GET /api/v1/auth/csrf, POST /api/v1/auth/sign-in/email and /api/v1/auth/sign-out with FOS_PHONE_CHECK_EMAIL');
    log('It never runs tailscale serve <target>, serve reset, funnel or up.');
    return 0;
  }
  const results = argv.includes('--keys') ? checkKeys(env) : await checkServe(env);
  const ok = print(results, log);
  log(ok ? 'phone-check: all good.' : 'phone-check: fix the FAIL lines above (docs/founderos/PHONE.md).');
  return ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then((code) => process.exit(code));
}
