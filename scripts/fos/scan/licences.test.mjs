// node --test scripts/fos/scan/licences.test.mjs (S-X-01): the licence check
// on package roots built at test time (no node_modules is committed).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { declaredLicence, licenceAllowed, licenceScan } from './licences.mjs';

/** A root at <tmp>/<dir> with a lockfile and installed packages: [name, licence, dev?, rawPkg?]. */
function fixture(dirs, daemonDeps = ['node-pty', '@xterm/headless', '@xterm/addon-serialize']) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'fos-licences-'));
  for (const [dir, pkgs] of Object.entries(dirs)) {
    const base = path.join(root, dir);
    mkdirSync(base, { recursive: true });
    const packages = { '': { name: dir } };
    for (const [name, licence, dev, raw] of pkgs) {
      const key = `node_modules/${name}`;
      packages[key] = { version: '1.0.0', ...(dev ? { dev: true } : {}) };
      mkdirSync(path.join(base, key), { recursive: true });
      writeFileSync(path.join(base, key, 'package.json'), JSON.stringify(raw ?? { name, version: '1.0.0', ...(licence === null ? {} : { license: licence }) }));
    }
    writeFileSync(path.join(base, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
    if (dir === 'desktop') writeFileSync(path.join(base, 'package.json'), JSON.stringify({ dependencies: Object.fromEntries(daemonDeps.map((d) => [d, '1.0.0'])) }));
  }
  return root;
}

const clean = { desktop: [['node-pty', 'MIT'], ['@xterm/headless', 'MIT'], ['@xterm/addon-serialize', 'MIT']] };

test('SPDX expressions', () => {
  for (const ok of ['MIT', 'Apache-2.0', '(MIT OR GPL-2.0)', 'MIT or GPL-2.0', '(MPL-2.0 OR Apache-2.0)', 'ISC AND MIT', '(BSD-3-Clause AND (MIT OR GPL-3.0))', 'BlueOak-1.0.0', 'CC0-1.0', '0BSD', 'Unlicense', 'BSD-2-Clause']) assert.ok(licenceAllowed(ok), ok);
  for (const no of ['AGPL-3.0', 'GPL-2.0', 'MIT AND GPL-2.0', 'Python-2.0', 'CC-BY-4.0', 'MPL-2.0', 'UNKNOWN', 'SEE LICENSE IN LICENSE', 'Apache-2.0 WITH LLVM-exception', '(MIT', 'MIT OR', '']) assert.equal(licenceAllowed(no), false, no);
});

test('the declared licence: string, object, legacy array, missing', () => {
  assert.equal(declaredLicence({ license: 'MIT' }), 'MIT');
  assert.equal(declaredLicence({ license: { type: 'ISC' } }), 'ISC');
  assert.equal(declaredLicence({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] }), '(MIT OR Apache-2.0)');
  assert.equal(declaredLicence({}), 'UNKNOWN');
});

test('an MIT fixture passes, the daemon is covered by desktop', () => {
  const root = fixture({ ...clean, web: [['a', 'MIT'], ['b', 'BSD-3-Clause', true]], 'contracts/conformance': [['ws', 'MIT']] });
  try {
    const r = licenceScan({ root });
    assert.deepEqual(r.findings, []);
    assert.ok(r.lines.some((l) => /licences web: ok \(1 production and 1 dev/.test(l)));
    assert.ok(r.lines.some((l) => /pty-daemon: covered by desktop/.test(l)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an AGPL fixture fails, dev only or not', () => {
  const root = fixture({ ...clean, web: [['bad', 'AGPL-3.0'], ['devbad', 'GPL-3.0', true]], 'contracts/conformance': [['ok', 'MIT']] });
  try {
    const { findings } = licenceScan({ root });
    assert.equal(findings.length, 2);
    assert.match(findings[0], /web: bad@1\.0\.0 is AGPL-3\.0/);
    assert.match(findings[1], /devbad@1\.0\.0 is GPL-3\.0 \(dev only\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unknown licence fails unless listed with a reason; a stale or changed entry fails', () => {
  const root = fixture({ ...clean, web: [['nolicence', null], ['py', 'Python-2.0']], 'contracts/conformance': [['ok', 'MIT']] });
  try {
    assert.equal(licenceScan({ root }).findings.length, 2);
    const allow = { 'web:nolicence': { licence: 'UNKNOWN', reason: 'MIT in its LICENSE file' }, 'web:py': { licence: 'Python-2.0', reason: 'PSF, permissive' } };
    assert.deepEqual(licenceScan({ root, allow }).findings, []);
    // The licence string must match exactly: a changed licence asks again.
    const changed = licenceScan({ root, allow: { ...allow, 'web:py': { licence: 'PSF-2.0', reason: 'x' } } }).findings;
    assert.ok(changed.some((f) => /py@1\.0\.0 is Python-2\.0/.test(f)));
    assert.ok(changed.some((f) => /LICENCE_ALLOW entry web:py \(PSF-2\.0\) matches nothing/.test(f)));
    // No reason, no pass.
    assert.equal(licenceScan({ root, allow: { ...allow, 'web:py': { licence: 'Python-2.0', reason: '' } } }).findings.length, 2);
    const stale = licenceScan({ root, allow: { ...allow, 'web:gone': { licence: 'MIT', reason: 'x' } } }).findings;
    assert.deepEqual(stale, ['LICENCE_ALLOW entry web:gone (MIT) matches nothing now; remove it']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a daemon package that is only a dev dependency fails; a missing lockfile fails', () => {
  const root = fixture({ desktop: [['node-pty', 'MIT']] }, ['node-pty']);
  try {
    const { findings } = licenceScan({ root });
    assert.ok(findings.some((f) => /@xterm\/headless isn't a production dependency/.test(f)));
    assert.ok(findings.some((f) => /web: no package-lock\.json/.test(f)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a staged daemon node_modules is read too', () => {
  const root = fixture({ ...clean, web: [['a', 'MIT']], 'contracts/conformance': [['ok', 'MIT']] });
  try {
    const nm = path.join(root, 'desktop/resources/pty-daemon/darwin-arm64/node_modules/node-pty');
    mkdirSync(path.join(nm, 'node_modules', 'inner'), { recursive: true });
    writeFileSync(path.join(nm, 'package.json'), JSON.stringify({ name: 'node-pty', version: '1.1.0', license: 'MIT' }));
    writeFileSync(path.join(nm, 'node_modules', 'inner', 'package.json'), JSON.stringify({ name: 'inner', version: '1.0.0', license: 'GPL-2.0' }));
    const { findings } = licenceScan({ root });
    assert.deepEqual(findings, ['desktop/resources/pty-daemon/darwin-arm64: inner@1.0.0 is GPL-2.0; not an allowed licence and not on LICENCE_ALLOW']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
