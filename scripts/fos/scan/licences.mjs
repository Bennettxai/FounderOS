// licences for security-scan (S-X-01, S §7.3): the licence of every
// installed npm package in the package roots below, dev tools included, read
// from the package's own package.json in node_modules (the lockfile says
// which packages are installed and whether they are dev only).
//
// Allowed: ALLOWED_LICENCES. An SPDX expression passes when an OR picks an
// allowed licence and every AND part is allowed; "WITH" exceptions, a
// missing licence and anything else fail unless LICENCE_ALLOW (in
// security-scan) lists the package with the exact licence string it carries
// and a reason. An entry that matches nothing now fails, so the list can't
// go stale. The PTY daemon has no package of its own: it is bundled from
// desktop/ and runs on desktop's production dependencies (DAEMON_PACKAGES),
// so desktop/ covers it, and a staged copy of its node_modules
// (desktop/resources/pty-daemon/<target>/node_modules) is read too when one
// is on disk.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const ALLOWED_LICENCES = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense'];

/** Package roots with a package-lock.json; the daemon is desktop's (above). */
export const LICENCE_DIRS = ['web', 'desktop', 'contracts/conformance'];

/** What the PTY daemon bundle loads at runtime (T §3.1); each must be a production dependency of desktop/. */
export const DAEMON_PACKAGES = ['node-pty', '@xterm/headless', '@xterm/addon-serialize'];

/** The licence string a package declares, or "UNKNOWN". */
export function declaredLicence(pkg) {
  let l = pkg?.license;
  if (l && typeof l === 'object') l = l.type;
  if (!l && Array.isArray(pkg?.licenses)) {
    const types = pkg.licenses.map((x) => (typeof x === 'string' ? x : x?.type)).filter(Boolean);
    l = types.length > 1 ? `(${types.join(' OR ')})` : types[0];
  }
  return typeof l === 'string' && l.trim() ? l.trim() : 'UNKNOWN';
}

/**
 * True when an SPDX expression is satisfied by the allowed licences:
 * parentheses group, OR needs one side, AND needs both (AND binds tighter).
 * Operators are matched in any case ("MIT or GPL-2.0"). A WITH exception, an
 * unknown id or a parse error is not allowed.
 */
export function licenceAllowed(expr, allowed = ALLOWED_LICENCES) {
  const ok = new Set(allowed);
  const toks = String(expr).replace(/([()])/g, ' $1 ').trim().split(/\s+/).filter(Boolean);
  let i = 0;
  const peek = () => toks[i];
  const isOp = (t, op) => typeof t === 'string' && t.toUpperCase() === op;
  function atom() {
    const t = toks[i++];
    if (t === '(') {
      const v = or();
      if (toks[i++] !== ')') throw new Error('unbalanced');
      return v;
    }
    if (t === undefined || t === ')' || isOp(t, 'OR') || isOp(t, 'AND')) throw new Error('bad token');
    if (isOp(peek(), 'WITH')) {
      i += 2;
      return false;
    }
    return ok.has(t);
  }
  function and() {
    let v = atom();
    while (isOp(peek(), 'AND')) {
      i++;
      v = atom() && v;
    }
    return v;
  }
  function or() {
    let v = and();
    while (isOp(peek(), 'OR')) {
      i++;
      v = and() || v;
    }
    return v;
  }
  try {
    const v = or();
    return i === toks.length && v;
  } catch {
    return false;
  }
}

/** Installed packages of one root, from its lockfile: {name, version, licence, dev}. */
export function installedPackages(dir) {
  const lockFile = path.join(dir, 'package-lock.json');
  if (!existsSync(lockFile)) return null;
  const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
  const out = [];
  for (const [key, entry] of Object.entries(lock.packages || {})) {
    if (!key || !key.includes('node_modules/') || entry.link) continue;
    const pj = path.join(dir, key, 'package.json');
    if (!existsSync(pj)) continue; // optional for another platform, not installed here
    const pkg = JSON.parse(readFileSync(pj, 'utf8'));
    out.push({ name: pkg.name || key.slice(key.lastIndexOf('node_modules/') + 13), version: pkg.version || '?', licence: declaredLicence(pkg), dev: !!(entry.dev || entry.devOptional) });
  }
  return out;
}

/** Packages in a node_modules folder with no lockfile (the staged daemon copy). */
export function walkNodeModules(nm) {
  const out = [];
  if (!existsSync(nm)) return out;
  for (const e of readdirSync(nm, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const dirs = e.name.startsWith('@') ? readdirSync(path.join(nm, e.name), { withFileTypes: true }).filter((s) => s.isDirectory()).map((s) => path.join(nm, e.name, s.name)) : [path.join(nm, e.name)];
    for (const d of dirs) {
      const pj = path.join(d, 'package.json');
      if (!existsSync(pj)) continue;
      const pkg = JSON.parse(readFileSync(pj, 'utf8'));
      out.push({ name: pkg.name, version: pkg.version || '?', licence: declaredLicence(pkg), dev: false });
      out.push(...walkNodeModules(path.join(d, 'node_modules')));
    }
  }
  return out;
}

/**
 * The scan. `allow` is LICENCE_ALLOW: { "<dir>:<package>": { licence, reason } }.
 * Returns { findings: string[], lines: string[] } (lines are the ok summaries).
 */
export function licenceScan({ root, dirs = LICENCE_DIRS, allow = {}, daemonPackages = DAEMON_PACKAGES, daemonDir = 'desktop' }) {
  const findings = [];
  const lines = [];
  const used = new Set();
  const check = (dir, list) => {
    let prod = 0;
    let dev = 0;
    let allowed = 0;
    const open = [];
    for (const p of list) {
      if (p.dev) dev++;
      else prod++;
      if (licenceAllowed(p.licence)) continue;
      const key = `${dir}:${p.name}`;
      const a = allow[key];
      if (a && a.licence === p.licence && a.reason) {
        used.add(key);
        allowed++;
        continue;
      }
      open.push(`${dir}: ${p.name}@${p.version} is ${p.licence}${p.dev ? ' (dev only)' : ''}; not an allowed licence and not on LICENCE_ALLOW`);
    }
    findings.push(...open);
    if (!open.length) lines.push(`licences ${dir}: ok (${prod} production and ${dev} dev packages; ${allowed} on LICENCE_ALLOW with reasons)`);
  };
  for (const dir of dirs) {
    const list = installedPackages(path.join(root, dir));
    if (!list) {
      findings.push(`${dir}: no package-lock.json`);
      continue;
    }
    if (list.length === 0) {
      findings.push(`${dir}: nothing installed (run npm ci there first)`);
      continue;
    }
    check(dir, list);
  }
  // The daemon's packages ship with the app: production dependencies of desktop/.
  const dpj = path.join(root, daemonDir, 'package.json');
  if (existsSync(dpj)) {
    const deps = JSON.parse(readFileSync(dpj, 'utf8')).dependencies || {};
    const missing = daemonPackages.filter((n) => !deps[n]);
    for (const n of missing) findings.push(`${daemonDir}: the PTY daemon's ${n} isn't a production dependency, so neither this scan's production count nor npm audit --omit=dev treats it as shipped`);
    if (!missing.length) lines.push(`licences pty-daemon: covered by ${daemonDir} (${daemonPackages.join(', ')} are production dependencies)`);
  }
  const staged = path.join(root, daemonDir, 'resources', 'pty-daemon');
  if (existsSync(staged)) {
    for (const t of readdirSync(staged, { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const list = walkNodeModules(path.join(staged, t.name, 'node_modules'));
      if (list.length) check(`${daemonDir}/resources/pty-daemon/${t.name}`, list);
    }
  }
  for (const k of Object.keys(allow)) if (!used.has(k)) findings.push(`LICENCE_ALLOW entry ${k} (${allow[k].licence}) matches nothing now; remove it`);
  return { findings, lines };
}
