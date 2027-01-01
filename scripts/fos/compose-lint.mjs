#!/usr/bin/env node
// compose-lint (W01-SEC-02c): the docker-compose files expose nothing and
// ship no secret.
//   1. every published port is bound to 127.0.0.1 ("127.0.0.1:HOST:CONTAINER"
//      or long syntax with host_ip: 127.0.0.1), so a container stack is never
//      reachable from the machine's network; a TLS proxy fronts a hosted box;
//   2. no secret variable has a default (${VAR:-value}): Postgres and Redis
//      passwords and every *_KEY, *_SECRET, *_TOKEN or *PASSWORD must be set
//      by the operator, written ${VAR:?set VAR}. An empty default
//      (${VAR:-}) is fine: it means "unset";
//   3. no secret is written into the file as a literal value.
// Usage: node scripts/fos/compose-lint.mjs [file ...]
//        (default: docker-compose.yml docker-compose.production.yml deploy/local/compose.yml)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const require = createRequire(path.join(root, 'web/package.json'));
const yaml = require('js-yaml');

export const SECRET_NAME = /(PASSWORD|PASSWD|SECRET|TOKEN|(^|_)KEY($|_)|_KEY$|APIKEY|PRIVATE)/i;
// Names that look secret but aren't.
const NOT_SECRET = new Set(['OPTIMAL_BCRYPT_COST']);

function stripComments(text) {
  return text
    .split('\n')
    .map((l) => (/^\s*#/.test(l) ? '' : l))
    .join('\n');
}

export function lintCompose(text, name = 'compose') {
  const problems = [];
  let doc;
  try {
    doc = yaml.load(text);
  } catch (e) {
    return [`${name}: not YAML: ${e.message}`];
  }
  const services = (doc && doc.services) || {};
  for (const [svc, def] of Object.entries(services)) {
    for (const p of (def && def.ports) || []) {
      if (typeof p === 'object' && p !== null) {
        if (p.host_ip !== '127.0.0.1') problems.push(`${name}: ${svc}: port ${JSON.stringify(p)} isn't bound to 127.0.0.1 (host_ip)`);
        continue;
      }
      const s = String(p).trim();
      if (!s.startsWith('127.0.0.1:')) problems.push(`${name}: ${svc}: port "${s}" isn't bound to 127.0.0.1 (write "127.0.0.1:${s}")`);
    }
    const env = (def && def.environment) || {};
    const pairs = Array.isArray(env)
      ? env.map((e) => { const i = String(e).indexOf('='); return i < 0 ? [String(e), null] : [String(e).slice(0, i), String(e).slice(i + 1)]; })
      : Object.entries(env);
    for (const [k, v] of pairs) {
      if (!SECRET_NAME.test(k) || NOT_SECRET.has(k) || v === null || v === undefined) continue;
      const val = String(v).trim();
      if (val === '' || /^\$\{[A-Za-z_][A-Za-z0-9_]*(:?[?-][^}]*)?\}$/.test(val) || /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(val)) continue;
      if (!val.includes('${')) problems.push(`${name}: ${svc}: ${k} is a literal secret in the file`);
    }
  }
  // Defaults on secret variables, anywhere in the file (URLs and commands too).
  const src = stripComments(text);
  for (const m of src.matchAll(/\$\$?\{([A-Za-z_][A-Za-z0-9_]*):?-([^}]*)\}/g)) {
    const [, v, def] = m;
    if (SECRET_NAME.test(v) && !NOT_SECRET.has(v) && def !== '') problems.push(`${name}: \${${v}:-...} gives a secret a default; write \${${v}:?set ${v}}`);
  }
  return [...new Set(problems)];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2).length ? process.argv.slice(2) : ['docker-compose.yml', 'docker-compose.production.yml', 'deploy/local/compose.yml'];
  let bad = 0;
  for (const f of files) {
    const abs = path.isAbsolute(f) ? f : path.join(root, f);
    const problems = lintCompose(fs.readFileSync(abs, 'utf8'), path.relative(root, abs));
    for (const p of problems) console.error(`compose-lint: ${p}`);
    bad += problems.length;
    if (!problems.length) console.log(`compose-lint: ${path.relative(root, abs)} ok`);
  }
  process.exit(bad ? 1 : 0);
}
