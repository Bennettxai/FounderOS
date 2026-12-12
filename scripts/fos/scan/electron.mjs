// The CSP and Electron check for security-scan (W01-SEC-15b, research 06
// §5.3): electronegativity over desktop/src, then the Electron specs that
// prove the same settings in the running app.
//
//   1. electronegativity 1.10.3, offline (scan-offline.cjs refuses its
//      translation fetch; its AvailableSecurityFixesGlobalCheck, which asks
//      GitHub for Electron releases, is left out: npm audit and the pinned
//      Electron cover that). The Electron version comes from
//      desktop/package.json. Every finding at MEDIUM or above must be on the
//      allow list security-scan passes in, keyed "<CHECK> <file>", with a
//      reason; an entry that no longer matches fails.
//   2. Playwright Electron, hidden, on the static fixture, with the API on a
//      closed port (so no run reaches :5300 or :8801): smoke.spec.ts (no
//      window.electron, the IPC registry and its sender refusals, sandboxed
//      renderers, no <webview>, the CSP on app:// with the build's hashes),
//      permissions.spec.ts, deeplink-auth.spec.ts and security-prefs.spec.ts
//      (each window's webPreferences, no new windows, the navigation lock).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ELECTRONEGATIVITY_VERSION = '1.10.3';
export const ELECTRON_SPECS = ['smoke.spec.ts', 'permissions.spec.ts', 'deeplink-auth.spec.ts', 'security-prefs.spec.ts'];
const SEVERITY = { INFORMATIONAL: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

// parseCsv reads electronegativity's CSV (quoted fields, "" escapes).
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  const keys = head.map((h) => h.trim());
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

// csvWhole is true when every row parsed from electronegativity's CSV is a
// whole finding: a check name, a known severity and a line:column location.
export function csvWhole(rows) {
  return rows.every((f) => /^[A-Z0-9_]+_CHECK$/.test(f.issue ?? '') && (f.severity ?? '') in SEVERITY && /^\d+:\d+$/.test(f.location ?? ''));
}

export function electronCheck({ root, allow, env = process.env, log = console.log }) {
  const findings = [];
  const fail = (m) => findings.push(m);
  const desktop = path.join(root, 'desktop');
  const en = env.FOS_ELECTRONEGATIVITY || path.join(os.homedir(), '.fos-tools', `electronegativity-${ELECTRONEGATIVITY_VERSION}`, 'node_modules', '@doyensec', 'electronegativity');
  if (!existsSync(path.join(en, 'package.json'))) return [`electronegativity ${ELECTRONEGATIVITY_VERSION} not found at ${en} (docs/founderos/SETUP.md, "Security scanners")`];
  const enVer = JSON.parse(readFileSync(path.join(en, 'package.json'), 'utf8')).version;
  if (enVer !== ELECTRONEGATIVITY_VERSION) return [`electronegativity ${enVer} found; the allow list is checked on ${ELECTRONEGATIVITY_VERSION}`];
  const pkg = JSON.parse(readFileSync(path.join(desktop, 'package.json'), 'utf8'));
  const electron = (pkg.devDependencies?.electron || pkg.dependencies?.electron || '').replace(/^[^\d]*/, '');
  if (!/^\d+\.\d+\.\d+$/.test(electron)) return [`desktop/package.json pins no exact Electron version (${electron || 'none'})`];

  // 1. electronegativity.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'fos-electron-'));
  try {
    // electronegativity 1.10.3 sometimes writes a torn CSV (seen about one run
    // in four: the first row overwritten mid-field, the rows after it out of
    // order), which would read as missing findings and stale allow entries.
    // Every row must name a *_CHECK, a known severity and a location; a torn
    // file is written again, up to three tries.
    let rows = null;
    for (let attempt = 1; attempt <= 3 && !rows; attempt++) {
      const csv = path.join(tmp, `electronegativity-${attempt}.csv`);
      const r = spawnSync(process.execPath, ['--require', path.join(root, 'scripts/fos/scan-offline.cjs'), path.join(en, 'dist', 'index.js'),
        '-i', 'src', '-r', '-v', 'false', '-e', electron, '-x', 'AvailableSecurityFixesGlobalCheck', '-o', csv], { cwd: desktop, encoding: 'utf8', maxBuffer: 64 << 20 });
      if (r.status !== 0 || !existsSync(csv)) return [`electronegativity failed (${r.status}):\n${`${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-10).join('\n')}`];
      const parsed = parseCsv(readFileSync(csv, 'utf8'));
      if (csvWhole(parsed)) rows = parsed;
    }
    if (!rows) return ['electronegativity wrote a torn CSV three times in a row; rerun the scan'];
    const used = new Set();
    const low = [];
    for (const f of rows) {
      const sev = SEVERITY[f.severity] ?? 4;
      const k = `${f.issue} ${f.filename}`;
      if (sev < SEVERITY.MEDIUM) {
        low.push(k);
        continue;
      }
      if (allow[k]) {
        used.add(k);
        continue;
      }
      fail(`electronegativity ${f.severity} ${f.issue} at ${f.filename}:${f.location} (${f.confidence}): ${f.description} (not on ELECTRON_ALLOW)`);
    }
    for (const k of Object.keys(allow)) if (!used.has(k)) fail(`ELECTRON_ALLOW entry ${k} matches nothing now; remove it`);
    log(`electron: electronegativity ${ELECTRONEGATIVITY_VERSION} on Electron ${electron}: ${rows.length} findings, ${rows.length - low.length} at medium or above, all ${used.size} rule-and-file pairs on the checked list${low.length ? `; ${low.length} low or informational` : ''}`);

    // 2. The running app.
    if (env.FOS_SCAN_SKIP_ELECTRON_BUILD !== '1') {
      const b = spawnSync('npm', ['run', 'build:dev'], { cwd: desktop, encoding: 'utf8', maxBuffer: 64 << 20 });
      if (b.status !== 0) return [...findings, `desktop npm run build:dev failed:\n${`${b.stdout}\n${b.stderr}`.trim().split('\n').slice(-10).join('\n')}`];
    }
    const outDir = path.join(env.FOS_SCAN_OUT || path.join(root, '.run', 'security-scan'), 'electron');
    mkdirSync(outDir, { recursive: true });
    const p = spawnSync(path.join(desktop, 'node_modules', '.bin', 'playwright'), ['test', '-c', 'tests/electron/playwright.config.ts', ...ELECTRON_SPECS, '--output', outDir, '--reporter', 'line'], {
      cwd: desktop,
      encoding: 'utf8',
      maxBuffer: 64 << 20,
      env: { ...env, FOS_SMOKE_TARGET: 'fixture', FOS_SMOKE_API_URL: 'http://127.0.0.1:9', FOS_HIDE_WINDOW: '1', CI: '1' },
    });
    const pOut = `${p.stdout}\n${p.stderr}`;
    const passed = pOut.match(/(\d+) passed/);
    const failedN = pOut.match(/(\d+) failed/);
    if (p.status !== 0 || failedN) fail(`Electron specs failed (${ELECTRON_SPECS.join(', ')}):\n${pOut.trim().split('\n').slice(-30).join('\n')}`);
    else log(`electron: ${passed ? passed[1] : '?'} Electron tests passed (${ELECTRON_SPECS.join(', ')}; hidden, fixture web app, API on a closed port)`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return findings;
}
