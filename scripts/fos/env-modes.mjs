#!/usr/bin/env node
// env-modes (W01-SEC-15e, research 06 F-26): every .env* file that holds a
// key must be readable by its owner only (mode 0600 or tighter). The gate's
// clean worktree has no env files, so the gate runs this on fixtures
// (env-modes.test.mjs) and the real check runs where the files live: dev.sh
// calls it before starting anything, and `security-scan envmodes` runs it
// over the working tree.
//
// A file "holds a key" when a KEY=value line has a non-empty value and a
// name that looks like a credential (KEY, SECRET, TOKEN, PASSWORD, DSN, a
// database or Redis URL, a private key ...) or a URL carrying a password. Templates (.env.example,
// .env.sample, .env.template, .env.dist) are skipped. Output names the file,
// its mode and the variable names that make it key-bearing, never a value.
//
// Usage: node scripts/fos/env-modes.mjs [root]   (default: the repo root)
// Exit 0 when every key-bearing file is 0600 or tighter, 1 otherwise, with a
// chmod line per file to run.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', '.git', 'deps', '_build', 'dist', 'build', 'out', '.vite', '.next', 'vendor', 'test-results', 'playwright-report', '.venv', 'venv', '__pycache__']);
const TEMPLATE = /\.(example|sample|template|dist|defaults)$/i;
const KEY_NAME = /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD|DSN|CREDENTIAL|PRIVATE|SALT|DATABASE_URL|DB_URL|REDIS_URL)/i;
// A URL with a password in it (postgres://user:pw@host) is a key whatever
// the variable is called.
const URL_WITH_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;

export function isEnvFile(name) {
  return name.startsWith('.env') && !TEMPLATE.test(name);
}

// keyNames returns the variable names whose value looks like a credential.
export function keyNames(text) {
  const names = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!value || /^(CHANGE_?ME|changeme|xxx+|<.*>)$/.test(value)) continue;
    if (KEY_NAME.test(m[1]) || URL_WITH_PASSWORD.test(value)) names.push(m[1]);
  }
  return names;
}

// findEnvFiles walks root (depth-limited, skipping dependency and build
// folders) and returns every non-template .env* regular file.
export function findEnvFiles(root, maxDepth = 5) {
  const out = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && depth < maxDepth) walk(p, depth + 1);
      } else if (e.isFile() && isEnvFile(e.name)) {
        out.push(p);
      }
    }
  };
  walk(root, 0);
  return out.sort();
}

// check returns one entry per key-bearing env file: its mode and whether
// group or other can read or write it.
export function check(root) {
  const results = [];
  for (const file of findEnvFiles(root)) {
    const st = lstatSync(file);
    let names;
    try {
      names = keyNames(readFileSync(file, 'utf8'));
    } catch (e) {
      results.push({ file, mode: st.mode & 0o777, keys: [], ok: false, error: `cannot read (${e.code})` });
      continue;
    }
    if (!names.length) continue;
    const mode = st.mode & 0o777;
    results.push({ file, mode, keys: names, ok: (mode & 0o077) === 0 });
  }
  return results;
}

export function report(root, results, log = console.log, err = console.error) {
  const rel = (f) => path.relative(root, f) || f;
  const bad = results.filter((r) => !r.ok);
  for (const r of results) {
    const where = `${rel(r.file)} (${r.mode.toString(8).padStart(4, '0')})`;
    if (r.error) err(`env-modes: ${where}: ${r.error}`);
    else if (!r.ok) err(`env-modes: ${where} holds ${r.keys.length} key${r.keys.length === 1 ? '' : 's'} (${r.keys.slice(0, 5).join(', ')}${r.keys.length > 5 ? ', ...' : ''}) and is readable beyond its owner. Run: chmod 600 ${JSON.stringify(r.file)}`);
  }
  if (!bad.length) log(`env-modes: ok (${results.length} key-bearing env file${results.length === 1 ? '' : 's'}, all 0600 or tighter)`);
  return bad.length === 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'));
  process.exit(report(root, check(root)) ? 0 : 1);
}
