#!/usr/bin/env node
// onebox-lint (W15-07, W15-09 to W15-11, W15-15): the one-box recipe in
// deploy/onebox keeps its rules. Each problem names its rule:
//
// compose.yml (and compose.loopback.yml over it)
//   only-proxy-publishes   no service but proxy has ports; the loopback
//                          override binds the proxy to 127.0.0.1 only
//   images-pinned          every image: and every Dockerfile.api FROM is
//                          pinned by digest (@sha256:<64 hex>)
//   no-secret-default      no ${SECRET:-value} default and no literal secret
//                          (the names compose-lint treats as secret)
//   data-network-only      postgres and redis sit on the data network only,
//                          and data is internal: true (no way out)
//   oe-no-ports            oe publishes and exposes nothing, on app only
//   api-production         api's environment has ENVIRONMENT=production and
//                          GIN_MODE=release
//   api-hosted-bind        api binds beyond loopback only as the hosted
//                          triple allows (W01-SEC-02a): production, trusted
//                          proxies naming the proxy's fixed address, no ports
//   profiles-off-by-default  redis and contentlab are in profiles; proxy,
//                          api, oe and postgres are not
//   contentlab-profile-off-by-default  contentlab is in profile contentlab
//   healthchecks           every service has a health check
//   env-file-outside-repo  api reads its env file from outside the repo
// Dockerfile.api (and its .dockerignore)
//   go-builder-matches-toolchain  the golang builder is at least go.mod's
//                          toolchain line
//   api-build-tag          go build runs with -tags fos_hosted
//   non-root               the final stage runs as a non-root USER
//   no-env-copied          no COPY or ADD of an env file, and the
//                          .dockerignore keeps **/.env and **/.env.* out
// docs/founderos/HOSTING.md, HOSTING-MIOSA.md
//   docs-env-real          every variable a doc names in backticks is read by
//                          code (the Go server, the desktop app, the Studio
//                          worker, OptimalEngine, Content Lab), the recipe
//                          (deploy/) or the preflight; every repo file it
//                          names exists
// Caddyfile
//   caddy-validate         caddy validate passes with test env values
//   caddy-single-site      one site, {$FOS_DOMAIN}, with tls {$FOS_TLS}
//   caddy-no-hsts          no second Strict-Transport-Security (Go sets it)
//   caddy-media-redacted   the access log and the runtime log replace
//                          /media/<token>
//
// Usage: node scripts/fos/onebox-lint.mjs [--dir DIR]   (default deploy/onebox)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { SECRET_NAME } from './compose-lint.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const require = createRequire(path.join(root, 'web/package.json'));
const yaml = require('js-yaml');

// Compose's merge tags (!override, !reset) as plain values.
const TAGS = ['!override', '!reset'].flatMap((tag) =>
  ['sequence', 'mapping', 'scalar'].map((kind) => new yaml.Type(tag, { kind, construct: (d) => d })),
);
const SCHEMA = yaml.DEFAULT_SCHEMA.extend(TAGS);

const NOT_SECRET = new Set(['OPTIMAL_BCRYPT_COST', 'OPTIMAL_BOOTSTRAP_SCOPES', 'OPTIMAL_BOOTSTRAP_WORKSPACES']);
const CORE = ['proxy', 'api', 'oe', 'postgres'];
const OPTIONAL = { redis: 'redis', contentlab: 'contentlab' };
const DIGEST = /@sha256:[0-9a-f]{64}$/;
const LOOPBACK = (h) => h === '127.0.0.1' || h === '::1' || h === 'localhost';

function stripComments(text) {
  return text
    .split('\n')
    .map((l) => (/^\s*#/.test(l) ? '' : l))
    .join('\n');
}

function envPairs(env) {
  if (!env) return [];
  if (Array.isArray(env)) {
    return env.map((e) => {
      const s = String(e);
      const i = s.indexOf('=');
      return i < 0 ? [s, null] : [s.slice(0, i), s.slice(i + 1)];
    });
  }
  return Object.entries(env).map(([k, v]) => [k, v === null || v === undefined ? null : String(v)]);
}

function networksOf(def) {
  const n = def && def.networks;
  if (!n) return ['default'];
  return Array.isArray(n) ? n.map(String) : Object.keys(n);
}

function load(text, name, problems) {
  try {
    return yaml.load(text, { schema: SCHEMA }) || {};
  } catch (e) {
    problems.push(['yaml', `${name}: not YAML: ${e.message.split('\n')[0]}`]);
    return null;
  }
}

/** Rules over compose.yml (and the loopback override). */
export function lintComposeFiles({ compose, loopback }, names = {}) {
  const problems = [];
  const cname = names.compose || 'compose.yml';
  const doc = load(compose, cname, problems);
  if (!doc) return problems;
  const services = doc.services || {};
  const add = (rule, msg) => problems.push([rule, `${cname}: ${msg}`]);

  for (const s of CORE) if (!services[s]) add('profiles-off-by-default', `service ${s} is missing`);

  for (const [svc, def] of Object.entries(services)) {
    if (!def) continue;
    // only-proxy-publishes / oe-no-ports
    if (svc !== 'proxy' && def.ports && def.ports.length) {
      add(svc === 'oe' ? 'oe-no-ports' : 'only-proxy-publishes', `${svc} publishes ports ${JSON.stringify(def.ports)}; only proxy may`);
    }
    // images-pinned
    if (def.image && !DIGEST.test(String(def.image))) add('images-pinned', `${svc}: image ${def.image} isn't pinned by digest`);
    if (!def.image && !def.build) add('images-pinned', `${svc} has neither image nor build`);
    // no-secret-default (literal values)
    for (const [k, v] of envPairs(def.environment)) {
      if (!SECRET_NAME.test(k) || NOT_SECRET.has(k) || v === null) continue;
      const val = v.trim();
      if (val === '' || val.includes('${')) continue;
      add('no-secret-default', `${svc}: ${k} is a literal secret in the file`);
    }
    // healthchecks
    const hc = def.healthcheck;
    if (!hc || hc.disable || !hc.test) add('healthchecks', `${svc} has no health check`);
  }

  // no-secret-default (defaults, anywhere in the file)
  for (const m of stripComments(compose).matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*):?-([^}]*)\}/g)) {
    const [, v, def] = m;
    if (SECRET_NAME.test(v) && !NOT_SECRET.has(v) && def !== '') add('no-secret-default', `\${${v}:-...} gives a secret a default; write \${${v}:?set ${v}} or an empty default`);
  }

  // data-network-only
  const nets = doc.networks || {};
  if (!nets.data || nets.data.internal !== true) add('data-network-only', 'the data network must be internal: true');
  for (const svc of ['postgres', 'redis']) {
    if (!services[svc]) continue;
    const n = networksOf(services[svc]);
    if (n.length !== 1 || n[0] !== 'data') add('data-network-only', `${svc} is on ${n.join(', ')}; it may sit on data only`);
  }

  // oe-no-ports
  const oe = services.oe;
  if (oe) {
    if (oe.expose && oe.expose.length) add('oe-no-ports', `oe exposes ${JSON.stringify(oe.expose)}`);
    const n = networksOf(oe);
    if (n.length !== 1 || n[0] !== 'app') add('oe-no-ports', `oe is on ${n.join(', ')}; it may sit on app only, where only the API reaches it`);
  }

  // api-production / api-hosted-bind / env-file-outside-repo
  const api = services.api;
  if (api) {
    const env = Object.fromEntries(envPairs(api.environment));
    if (env.ENVIRONMENT !== 'production') add('api-production', `api's environment has ENVIRONMENT=${env.ENVIRONMENT ?? '(unset)'}, want production`);
    if (env.GIN_MODE !== 'release') add('api-production', `api's environment has GIN_MODE=${env.GIN_MODE ?? '(unset)'}, want release (gin's debug mode logs its route table)`);
    const host = (env.SERVER_HOST || '').trim();
    if (host && !LOOPBACK(host)) {
      const proxyIP = (() => {
        const n = services.proxy && services.proxy.networks;
        return n && !Array.isArray(n) && n.edge && n.edge.ipv4_address;
      })();
      const trusted = (env.FOS_TRUSTED_PROXIES || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (env.ENVIRONMENT !== 'production') add('api-hosted-bind', `api binds ${host} outside production`);
      if (!trusted.length) add('api-hosted-bind', `api binds ${host} without FOS_TRUSTED_PROXIES`);
      else if (!proxyIP || !trusted.every((t) => t === `${proxyIP}/32` || t === proxyIP)) add('api-hosted-bind', `FOS_TRUSTED_PROXIES (${trusted.join(',')}) must name only the proxy's fixed edge address (${proxyIP || 'none set'})`);
      if (api.ports && api.ports.length) add('api-hosted-bind', 'api binds beyond loopback and publishes ports');
    }
    const files = [].concat(api.env_file || []).map((f) => (typeof f === 'string' ? f : f && f.path)).filter(Boolean);
    if (!files.length) add('env-file-outside-repo', 'api has no env_file');
    for (const f of files) {
      const lit = f.replace(/^\$\{[A-Za-z_][A-Za-z0-9_]*:-([^}]*)\}$/, '$1');
      if (!path.isAbsolute(lit) || lit.startsWith(root)) add('env-file-outside-repo', `api's env_file ${f} must be an absolute path outside the repo`);
    }
  }

  // profiles
  for (const s of CORE) if (services[s] && services[s].profiles) add('profiles-off-by-default', `${s} is in profiles ${JSON.stringify(services[s].profiles)}; the core runs by default`);
  for (const [svc, profile] of Object.entries(OPTIONAL)) {
    const def = services[svc];
    if (!def) continue;
    const p = def.profiles || [];
    const rule = svc === 'contentlab' ? 'contentlab-profile-off-by-default' : 'profiles-off-by-default';
    if (!p.length) add(rule, `${svc} runs by default; put it in profile ${profile}`);
    else if (!p.includes(profile)) add(rule, `${svc} is in profiles ${JSON.stringify(p)}, want ${profile}`);
  }
  for (const [svc, def] of Object.entries(services)) {
    if (!CORE.includes(svc) && !OPTIONAL[svc] && def && !def.profiles) add('profiles-off-by-default', `${svc} is neither a core service nor in a profile`);
  }

  // The loopback override.
  if (loopback !== undefined) {
    const lname = names.loopback || 'compose.loopback.yml';
    const over = load(loopback, lname, problems);
    if (over) {
      for (const [svc, def] of Object.entries(over.services || {})) {
        if (!def || !def.ports) continue;
        if (svc !== 'proxy') problems.push(['only-proxy-publishes', `${lname}: ${svc} publishes ports; only proxy may`]);
        for (const p of def.ports) {
          const ok = typeof p === 'object' ? LOOPBACK(String(p.host_ip || '')) : /^(127\.0\.0\.1|\[::1\]):/.test(String(p).trim());
          if (!ok) problems.push(['only-proxy-publishes', `${lname}: ${svc} port ${JSON.stringify(p)} isn't bound to 127.0.0.1`]);
        }
      }
      for (const m of stripComments(loopback).matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*):?-([^}]*)\}/g)) {
        if (SECRET_NAME.test(m[1]) && m[2] !== '') problems.push(['no-secret-default', `${lname}: \${${m[1]}:-...} gives a secret a default`]);
      }
    }
  }
  return problems;
}

function versionAtLeast(have, want) {
  const a = have.split('.').map(Number);
  const b = want.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** Rules over Dockerfile.api, its .dockerignore and go.mod. */
export function lintDockerfile({ dockerfile, dockerignore, gomod }, names = {}) {
  const problems = [];
  const dname = names.dockerfile || 'Dockerfile.api';
  const add = (rule, msg) => problems.push([rule, `${dname}: ${msg}`]);
  // Join continuation lines; drop comments.
  const lines = dockerfile
    .replace(/\\\r?\n/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const stages = [];
  for (const l of lines) {
    const m = l.match(/^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i);
    if (m) stages.push({ image: m[1], name: m[2] || '', lines: [] });
    else if (stages.length) stages[stages.length - 1].lines.push(l);
  }
  if (!stages.length) add('images-pinned', 'no FROM line');
  const names_ = new Set(stages.map((s) => s.name).filter(Boolean));
  for (const s of stages) {
    if (names_.has(s.image) || s.image === 'scratch') continue;
    if (!DIGEST.test(s.image)) add('images-pinned', `FROM ${s.image} isn't pinned by digest`);
  }
  // go-builder-matches-toolchain
  const tc = (gomod.match(/^toolchain\s+go(\d+\.\d+(?:\.\d+)?)/m) || gomod.match(/^go\s+(\d+\.\d+(?:\.\d+)?)/m) || [])[1];
  const golang = stages.filter((s) => /^(docker\.io\/)?(library\/)?golang:/.test(s.image));
  if (!golang.length) add('go-builder-matches-toolchain', 'no golang builder stage');
  for (const s of golang) {
    const v = (s.image.match(/golang:(\d+\.\d+(?:\.\d+)?)/) || [])[1];
    if (!v || !tc) add('go-builder-matches-toolchain', `can't read the Go version of ${s.image} or go.mod's toolchain`);
    else if (!versionAtLeast(v, tc)) add('go-builder-matches-toolchain', `the builder is Go ${v}, below go.mod's toolchain go${tc}`);
    const gotc = s.lines.find((l) => /GOTOOLCHAIN=/.test(l));
    if (gotc && !/GOTOOLCHAIN=local\b/.test(gotc)) add('go-builder-matches-toolchain', 'GOTOOLCHAIN must be local, so the build never downloads another toolchain');
  }
  // api-build-tag
  const builds = lines.filter((l) => /^RUN\b.*\bgo build\b/.test(l));
  if (!builds.length) add('api-build-tag', 'no go build step');
  for (const b of builds) {
    const tags = (b.match(/-tags[= ](?:"([^"]+)"|'([^']+)'|(\S+))/) || []).slice(1).find(Boolean) || '';
    if (!tags.split(/[ ,]/).includes('fos_hosted')) add('api-build-tag', `go build without -tags fos_hosted: ${b}`);
    if (!/\.\/cmd\/server\b/.test(b)) add('api-build-tag', `go build doesn't build ./cmd/server: ${b}`);
  }
  // non-root
  const last = stages[stages.length - 1];
  if (last) {
    const users = last.lines.filter((l) => /^USER\s+/i.test(l));
    const user = users.length ? users[users.length - 1].split(/\s+/)[1] : '';
    if (!user || /^(root|0)(:|$)/.test(user)) add('non-root', `the final stage runs as ${user || 'root (no USER)'}`);
  }
  // no-env-copied
  for (const l of lines) {
    const m = l.match(/^(COPY|ADD)\s+(.*)$/i);
    if (!m) continue;
    const parts = m[2].split(/\s+/).filter((p) => !p.startsWith('--'));
    for (const src of parts.slice(0, -1)) if (/(^|\/)\.env|\.env$/.test(src)) add('no-env-copied', `${m[1]} ${src} copies an env file`);
  }
  const ign = (dockerignore || '').split('\n').map((l) => l.trim());
  for (const want of ['**/.env', '**/.env.*']) {
    if (!ign.includes(want)) problems.push(['no-env-copied', `${names.dockerignore || 'Dockerfile.api.dockerignore'}: doesn't list ${want}`]);
  }
  return problems;
}

/** Rules over the Caddyfile. validate=false skips running caddy. */
export function lintCaddyfile(text, { name = 'Caddyfile', file, validate = true } = {}) {
  const problems = [];
  const add = (rule, msg) => problems.push([rule, `${name}: ${msg}`]);
  const src = text
    .split('\n')
    .map((l) => l.replace(/(^|\s)#.*$/, ''))
    .join('\n');
  // Top-level blocks: the global options block is the one with no address.
  const sites = [...src.matchAll(/^(\S[^{\n]*)\{\s*$/gm)].map((m) => m[1].trim()).filter((a) => a !== '');
  if (sites.length !== 1 || sites[0] !== '{$FOS_DOMAIN}') add('caddy-single-site', `sites ${JSON.stringify(sites)}; want exactly one, {$FOS_DOMAIN}`);
  if (!/^\s*tls\s+\{\$FOS_TLS\}\s*$/m.test(src)) add('caddy-single-site', 'the site has no tls {$FOS_TLS}');
  if (/strict-transport-security/i.test(src)) add('caddy-no-hsts', 'sets Strict-Transport-Security; the Go server already does in production');
  const redacts = /request>uri\s+regexp\s+\S*\/media\/\S+\s+\S*\/media\/REDACTED/;
  const at = src.search(/^\{\$FOS_DOMAIN\}\s*\{/m);
  const [globalPart, sitePart] = at < 0 ? [src, ''] : [src.slice(0, at), src.slice(at)];
  if (!redacts.test(sitePart)) add('caddy-media-redacted', "the site's access log doesn't replace /media/<token> (request>uri regexp ... /media/REDACTED)");
  if (!redacts.test(globalPart)) add('caddy-media-redacted', "the runtime log (global options) doesn't replace /media/<token>");
  if (validate) {
    const caddy = ['/opt/homebrew/bin/caddy', '/usr/local/bin/caddy', '/usr/bin/caddy'].find((p) => fs.existsSync(p))
      || spawnSync('sh', ['-c', 'command -v caddy'], { encoding: 'utf8' }).stdout.trim();
    if (!caddy) {
      add('caddy-validate', 'caddy is not installed, so the Caddyfile was not validated (brew install caddy)');
    } else {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fos-onebox-lint-'));
      let cfg = file;
      if (!cfg) {
        cfg = path.join(tmp, 'Caddyfile');
        fs.writeFileSync(cfg, text);
      }
      const r = spawnSync(caddy, ['validate', '--adapter', 'caddyfile', '--config', cfg], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HOME: tmp,
          XDG_DATA_HOME: path.join(tmp, 'data'),
          XDG_CONFIG_HOME: path.join(tmp, 'config'),
          FOS_DOMAIN: 'app.example.test',
          FOS_TLS: 'internal',
          FOS_CADDY_ADMIN: 'off',
          FOS_HTTP_PORT: '9302',
          FOS_HTTPS_PORT: '9301',
        },
      });
      fs.rmSync(tmp, { recursive: true, force: true });
      if (r.status !== 0) {
        const err = `${r.stderr}${r.stdout}`.split('\n').filter((l) => /Error|error/.test(l)).pop() || `exit ${r.status}`;
        add('caddy-validate', `caddy validate failed: ${err.replace(/^\{.*"msg":"([^"]+)".*$/, '$1').trim()}`);
      }
    }
  }
  return problems;
}

// Where a variable counts as read (docs-env-real): source, not tests or docs.
const READERS = [
  'desktop/backend-go/cmd', 'desktop/backend-go/internal', 'desktop/src', 'deploy',
  'scripts/fos/onebox-preflight.mjs', 'scripts/fos/dev.sh', 'scripts/fos/db-roles',
  'workers/studio', 'optimal-engine/config', 'optimal-engine/deploy', 'optimal-engine/lib',
  'services/content-lab/src',
];
const READ_EXT = /\.(go|ts|tsx|mjs|js|sh|py|ex|exs|ya?ml|sql)$|(^|\/)(Caddyfile|Dockerfile[^/]*|[^/.]+)$/;
const SKIP = new Set(['node_modules', 'deps', '_build', 'dist', '.git', 'testdata', 'fixtures', '__pycache__', '.venv']);
let readNames;
function namesReadByCode() {
  if (readNames) return readNames;
  readNames = new Set();
  const visit = (p) => {
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      for (const n of fs.readdirSync(p)) if (!SKIP.has(n)) visit(path.join(p, n));
      return;
    }
    if (!READ_EXT.test(p) || /(_test\.go|\.test\.[mc]?[jt]sx?|\.spec\.[jt]s)$/.test(p) || st.size > 2 << 20) return;
    for (const m of fs.readFileSync(p, 'utf8').matchAll(/[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+/g)) readNames.add(m[0]);
  };
  for (const r of READERS) visit(path.join(root, r));
  return readNames;
}

/** docs-env-real over one doc's text. */
export function lintDocEnv(text, name = 'doc', { exists = (rel) => fs.existsSync(path.join(root, rel)), read = namesReadByCode } = {}) {
  const problems = [];
  const names = read();
  const seen = new Set();
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const token = m[1].trim();
    for (const v of token.matchAll(/(?:^|[\s{$(=:,])([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?==|\b)/g)) {
      const env = v[1];
      if (seen.has(env)) continue;
      seen.add(env);
      if (!names.has(env)) problems.push(['docs-env-real', `${name}: ${env} isn't read by any code, the recipe or the preflight`]);
    }
    // Repo paths: a token with a slash, no spaces or placeholders, not a URL
    // and not a path on the box.
    const file = token.replace(/[:#].*$/, '').replace(/\/\*\*$/, '');
    if (/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._*-]+)+\/?$/.test(file) && !/\*/.test(file) && !/^(https?|wss?):/.test(token) && !token.startsWith('/')) {
      if (!/^(app|api|bgo|web|desktop|deploy|docs|scripts|spec|research|services|workers|optimal-engine|frontend)\//.test(file)) continue;
      const rel = file.replace(/^bgo\//, 'desktop/backend-go/');
      if (!exists(rel.replace(/\/$/, ''))) problems.push(['docs-env-real', `${name}: ${file} doesn't exist`]);
    }
  }
  return problems;
}

/** Every rule over a recipe folder (deploy/onebox by default). */
export function lintOnebox(dir = path.join(root, 'deploy/onebox'), { validate = true } = {}) {
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  const rel = (f) => path.relative(root, path.join(dir, f));
  const exists = (f) => fs.existsSync(path.join(dir, f));
  return [
    ...lintComposeFiles(
      { compose: read('compose.yml'), loopback: exists('compose.loopback.yml') ? read('compose.loopback.yml') : undefined },
      { compose: rel('compose.yml'), loopback: rel('compose.loopback.yml') },
    ),
    ...lintDockerfile(
      { dockerfile: read('Dockerfile.api'), dockerignore: exists('Dockerfile.api.dockerignore') ? read('Dockerfile.api.dockerignore') : '', gomod: fs.readFileSync(path.join(root, 'desktop/backend-go/go.mod'), 'utf8') },
      { dockerfile: rel('Dockerfile.api'), dockerignore: rel('Dockerfile.api.dockerignore') },
    ),
    ...lintCaddyfile(read('Caddyfile'), { name: rel('Caddyfile'), file: path.join(dir, 'Caddyfile'), validate }),
    ...['docs/founderos/HOSTING.md', 'docs/founderos/HOSTING-MIOSA.md']
      .filter((d) => fs.existsSync(path.join(root, d)))
      .flatMap((d) => lintDocEnv(fs.readFileSync(path.join(root, d), 'utf8'), d)),
  ];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf('--dir');
  const dir = i > 0 ? path.resolve(process.argv[i + 1]) : path.join(root, 'deploy/onebox');
  const problems = lintOnebox(dir);
  for (const [rule, msg] of problems) console.error(`onebox-lint: [${rule}] ${msg}`);
  if (!problems.length) console.log(`onebox-lint: ${path.relative(root, dir) || dir} ok (compose, loopback override, Dockerfile.api, Caddyfile validated)`);
  process.exit(problems.length ? 1 : 0);
}
