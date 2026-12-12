// onebox-preflight (W15-16): checks the one box's env file before
// `docker compose up`, so a hosted server never starts on a file that would
// run it unsafely. Never prints a value: every message names the setting.
//
// Refused (each problem names its rule):
//   mode             the file is wider than 0600
//   parse            a line that isn't KEY=VALUE, or a key set twice
//   keys             a key upstream's Validate() requires is missing or
//                    short (SECRET_KEY, TOKEN_ENCRYPTION_KEY, REDIS_KEY_HMAC_SECRET,
//                    INTERNAL_API_SECRET, WEBHOOK_SIGNING_SECRET), or one the
//                    box needs (POSTGRES_PASSWORD, OPTIMAL_BOOTSTRAP_KEY,
//                    OE_CONNECTOR_KEY); keys reused for two settings
//   placeholder      a CHANGE_ME, <...>, "your-..." or other placeholder value
//   https            BASE_URL, APP_URL, FOUNDEROS_API_URL or FOS_WORKER_PUBLIC_URL
//                    isn't https://<FOS_DOMAIN> (FOS_DOMAIN and FOS_TLS must
//                    be set)
//   origins          ALLOWED_ORIGINS isn't exactly the public origin (plus
//                    app://localhost)
//   signup           FOS_SIGNUP isn't invite
//   fakes            FOS_FAKES is set
//   miosa-upstream   upstream's MIOSA_API_KEY is set
//   container-manager  CONTAINER_MANAGER_ENABLED is true
//   dsn              MIGRATE_DATABASE_URL, DATABASE_URL or FOS_DATABASE_URL is
//                    missing, logs in as the wrong role (fos_migrator,
//                    bos_app, fos_app), points at localhost, carries a
//                    password 02-roles.sh can't use, or reuses a password
//                    (POSTGRES_PASSWORD included)
//   storage          FOS_STORAGE isn't s3 with its four settings
//   backup           FOS_BACKUP_AGE_RECIPIENT isn't an age public key
//   profile          a profile turned on (REDIS_URL, CINTEL_URL) without the
//                    settings it needs
//
// --loopback (deploy/onebox/smoke.sh, TestOneBoxLoopback): the public origin
// may be https://127.0.0.1:<port> and FOS_TLS may be internal.
import fs from 'node:fs';

const KEYS = {
  SECRET_KEY: 32,
  REDIS_KEY_HMAC_SECRET: 32,
  INTERNAL_API_SECRET: 32,
  WEBHOOK_SIGNING_SECRET: 16,
  POSTGRES_PASSWORD: 24,
  OE_CONNECTOR_KEY: 32,
};
const PUBLIC_URLS = ['BASE_URL', 'APP_URL', 'FOUNDEROS_API_URL', 'FOS_WORKER_PUBLIC_URL'];
const PLACEHOLDER = /CHANGE[_-]?ME|REPLACE[_-]?ME|placeholder|\bTODO\b|<[^>]*>|\byour[-_ ]|^x{4,}$|^\.\.\.$|^\*+$/i;
const APP_PASSWORD = /^[A-Za-z0-9_-]{24,}$/;

/** KEY=VALUE pairs of an env file, with the parse problems. */
export function parseEnv(text) {
  const values = new Map();
  const problems = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const l = line.trim();
    if (!l || l.startsWith('#')) return;
    const m = l.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) {
      problems.push(['parse', `line ${i + 1} isn't KEY=VALUE (docker's env_file reads no export, spaces around = or continuation lines)`]);
      return;
    }
    let v = m[2];
    if (/^".*"$/.test(v) || /^'.*'$/.test(v)) v = v.slice(1, -1);
    if (values.has(m[1])) problems.push(['parse', `${m[1]} is set twice`]);
    values.set(m[1], v);
  });
  return { values, problems };
}

function dsn(v) {
  try {
    const u = new URL(v);
    if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') return null;
    return { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password), raw: u.password, host: u.hostname, db: u.pathname.replace(/^\//, '') };
  } catch {
    return null;
  }
}

/** Every problem with an env file's text (and its mode, when given). */
export function checkEnv(text, { mode, loopback = false } = {}) {
  const problems = [];
  const add = (rule, msg) => problems.push([rule, msg]);
  if (mode !== undefined && (mode & 0o777 & ~0o600) !== 0) {
    add('mode', `the file is mode ${(mode & 0o777).toString(8).padStart(3, '0')}; it holds every key, so chmod 600 it`);
  }
  const { values, problems: parse } = parseEnv(text);
  problems.push(...parse);
  const get = (k) => (values.get(k) ?? '').trim();

  // placeholder
  for (const [k, v] of values) if (v && PLACEHOLDER.test(v.trim())) add('placeholder', `${k} holds a placeholder`);

  // keys
  for (const [k, min] of Object.entries(KEYS)) {
    const v = get(k);
    if (!v) add('keys', `${k} is missing`);
    else if (v.length < min) add('keys', `${k} is ${v.length} characters; it needs at least ${min}`);
  }
  const tek = get('TOKEN_ENCRYPTION_KEY');
  if (!tek) add('keys', 'TOKEN_ENCRYPTION_KEY is missing');
  else if (!/^[A-Za-z0-9+/]{43}=$/.test(tek) || Buffer.from(tek, 'base64').length !== 32) add('keys', 'TOKEN_ENCRYPTION_KEY must be 32 bytes in base64 (openssl rand -base64 32)');
  const oe = get('OPTIMAL_BOOTSTRAP_KEY');
  if (!oe) add('keys', 'OPTIMAL_BOOTSTRAP_KEY is missing');
  else if (!/^oe_[0-9a-f]{24}_[0-9a-f]{48}$/.test(oe)) add('keys', 'OPTIMAL_BOOTSTRAP_KEY must be oe_<24 hex>_<48 hex>');
  const seen = new Map();
  for (const k of [...Object.keys(KEYS), 'TOKEN_ENCRYPTION_KEY', 'OPTIMAL_BOOTSTRAP_KEY', 'FOS_S3_SECRET', 'CINTEL_INTERNAL_KEY', 'REDIS_PASSWORD']) {
    const v = get(k);
    if (!v) continue;
    if (seen.has(v)) add('keys', `${k} reuses ${seen.get(v)}'s value; every key must be its own`);
    else seen.set(v, k);
  }

  // https
  const domain = get('FOS_DOMAIN');
  const tls = get('FOS_TLS');
  if (!domain) add('https', 'FOS_DOMAIN is missing (the public host, app.<domain>)');
  else if (!/^[a-z0-9.-]+$/i.test(domain) || domain.includes('..')) add('https', 'FOS_DOMAIN must be a bare host name (no scheme, port or path)');
  else if (!loopback && (/^(localhost|127\.|\[?::1)/.test(domain) || /^\d+\.\d+\.\d+\.\d+$/.test(domain))) add('https', 'FOS_DOMAIN must be the public host name, not an address');
  if (!tls) add('https', 'FOS_TLS is missing (the email Let\'s Encrypt writes to)');
  else if (tls === 'internal') {
    if (!loopback) add('https', 'FOS_TLS is internal (a local CA no browser trusts); set the ACME email');
  } else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(tls)) add('https', 'FOS_TLS must be an email address');
  let origin = '';
  for (const k of PUBLIC_URLS) {
    const v = get(k);
    if (!v) {
      add('https', `${k} is missing`);
      continue;
    }
    let u;
    try {
      u = new URL(v);
    } catch {
      add('https', `${k} isn't a URL`);
      continue;
    }
    if (u.protocol !== 'https:') {
      add('https', `${k} is ${u.protocol.replace(':', '')}, not https`);
      continue;
    }
    if (u.username || u.password) add('https', `${k} carries credentials`);
    const hostOk = domain && u.hostname === domain.toLowerCase() && (u.port === '' || loopback);
    if (!hostOk) add('https', `${k} must be https://<FOS_DOMAIN>${loopback ? '[:port]' : ''}`);
    else if (!origin) origin = u.origin;
    else if (u.origin !== origin) add('https', `${k} names another origin than ${PUBLIC_URLS[0]}`);
  }

  // origins
  const origins = get('ALLOWED_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean);
  if (!origins.length) add('origins', 'ALLOWED_ORIGINS is missing');
  else if (origin) {
    const extra = origins.filter((o) => o !== origin && o !== 'app://localhost');
    if (!origins.includes(origin)) add('origins', 'ALLOWED_ORIGINS must include the public origin (BASE_URL\'s)');
    if (extra.length) add('origins', `ALLOWED_ORIGINS has ${extra.length} origin${extra.length === 1 ? '' : 's'} besides the public origin and app://localhost`);
    if (new Set(origins).size !== origins.length) add('origins', 'ALLOWED_ORIGINS lists an origin twice');
  }

  // signup, fakes, upstream MIOSA, container manager
  if (get('FOS_SIGNUP') !== 'invite') add('signup', `FOS_SIGNUP is ${get('FOS_SIGNUP') ? 'not invite' : 'missing'}; a hosted box signs up by invite only`);
  if (get('FOS_FAKES')) add('fakes', 'FOS_FAKES is set; a hosted box answers only from real services');
  if (get('MIOSA_API_KEY')) add('miosa-upstream', "MIOSA_API_KEY (upstream's) is set; FounderOS reads FOS_MIOSA_API_KEY");
  if (/^(1|true|yes|on)$/i.test(get('CONTAINER_MANAGER_ENABLED'))) add('container-manager', 'CONTAINER_MANAGER_ENABLED is true; the hosted build has no container sandbox');

  // dsn
  // W01 (2026-11-25): the migrator is fos_migrator, an ordinary owner that
  // 02-roles.sh makes; the superuser (POSTGRES_PASSWORD) is only the init
  // scripts' and backup.sh's, over the socket.
  const want = { MIGRATE_DATABASE_URL: 'fos_migrator', DATABASE_URL: 'bos_app', FOS_DATABASE_URL: 'fos_app' };
  const pw = new Map();
  for (const [k, user] of Object.entries(want)) {
    const v = get(k);
    if (!v) {
      add('dsn', `${k} is missing`);
      continue;
    }
    const d = dsn(v);
    if (!d) {
      add('dsn', `${k} isn't a postgres:// URL`);
      continue;
    }
    if (d.user !== user) add('dsn', `${k} must log in as ${user}`);
    if (/localhost/i.test(v)) add('dsn', `${k} names localhost, which upstream refuses in production; the host is postgres`);
    if (d.db !== 'founderos') add('dsn', `${k} must name the founderos database`);
    if (!APP_PASSWORD.test(d.raw)) add('dsn', `${k}'s password must be at least 24 letters, digits, _ or - (02-roles.sh reads it as written)`);
    if (d.pass) {
      if (pw.has(d.pass)) add('dsn', `${k} reuses ${pw.get(d.pass)}'s password`);
      else pw.set(d.pass, k);
    }
  }
  const mig = dsn(get('MIGRATE_DATABASE_URL'));
  if (mig && get('POSTGRES_PASSWORD') && mig.pass === get('POSTGRES_PASSWORD')) add('dsn', 'MIGRATE_DATABASE_URL reuses POSTGRES_PASSWORD; the migrator has its own password');

  // storage
  if (get('FOS_STORAGE') !== 's3') add('storage', 'FOS_STORAGE must be s3 (a container\'s own filesystem loses every upload)');
  for (const k of ['FOS_S3_ENDPOINT', 'FOS_S3_BUCKET', 'FOS_S3_KEY', 'FOS_S3_SECRET']) if (!get(k)) add('storage', `${k} is missing`);
  const ep = get('FOS_S3_ENDPOINT');
  if (ep && !/^https:\/\/[^/]+\/?$/.test(ep) && !(loopback && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(ep))) add('storage', 'FOS_S3_ENDPOINT must be an https origin with no path');

  // backup
  if (!/^age1[0-9a-z]{58}$/.test(get('FOS_BACKUP_AGE_RECIPIENT'))) add('backup', 'FOS_BACKUP_AGE_RECIPIENT must be an age public key (age1...); its private key stays off the box');

  // profile
  if (get('REDIS_URL')) {
    if (!get('REDIS_PASSWORD')) add('profile', 'REDIS_URL is set without REDIS_PASSWORD (the redis profile)');
    else if (!get('REDIS_URL').includes(`:${get('REDIS_PASSWORD')}@`)) add('profile', "REDIS_URL doesn't carry REDIS_PASSWORD");
  }
  if (get('CINTEL_URL')) {
    for (const k of ['CINTEL_INTERNAL_KEY', 'CINTEL_DATABASE_URL', 'CINTEL_INTERNAL_DB_URL']) if (!get(k)) add('profile', `CINTEL_URL is set without ${k} (the contentlab profile)`);
    const int = dsn(get('CINTEL_INTERNAL_DB_URL'));
    if (int && (int.user !== 'fos_internal' || int.db !== 'fos_cintel' || !APP_PASSWORD.test(int.raw))) add('profile', 'CINTEL_INTERNAL_DB_URL must log in as fos_internal to fos_cintel with a 24+ character password');
  }
  return problems;
}

/** checkEnv on a file, with its mode. */
export function checkEnvFile(file, opts = {}) {
  const st = fs.statSync(file);
  return checkEnv(fs.readFileSync(file, 'utf8'), { ...opts, mode: st.mode });
}
