#!/usr/bin/env node
// W16-15: FounderOS's side of the pairs (spec/v2/workstreams/W16-parity.md §3.8).
//
//   node scripts/fos/parity/capture-founderos.mjs [--only screen,screen] [--out DIR]
//
// Runs the Playwright `layout` project, which builds the web app and serves the
// production build with `vite preview` (here on 127.0.0.1:5397), opens every record
// state with its mock, viewport and appearance, and, because FOS_PARITY_CAPTURE is
// set, saves research/v2/parity/<screen>[@390][--<state>].founderos.png. Headless;
// the layout results print as usual. Then run pairs.mjs.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARITY_DIR, WEB } from './lib.mjs';

export function playwrightArgs(only, output) {
  const args = ['playwright', 'test', '--project=layout', '--grep-invert', 'self-test', `--output=${output}`, '--reporter=line'];
  if (only?.length) args.push('--grep', only.map((s) => `layout: ${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `).join('|'));
  return args;
}

function main(argv) {
  const o = argv.indexOf('--only');
  const only = o >= 0 ? argv[o + 1].split(',') : null;
  const d = argv.indexOf('--out');
  const out = d >= 0 ? resolve(argv[d + 1]) : PARITY_DIR;
  if (argv.includes('--headed') || process.env.PWDEBUG) {
    console.error('capture-founderos: refused, captures are headless');
    return 2;
  }
  const output = mkdtempSync(join(tmpdir(), 'fos-parity-pw-'));
  const res = spawnSync('npx', playwrightArgs(only, output), {
    cwd: WEB,
    stdio: 'inherit',
    env: {
      ...process.env,
      FOS_PARITY_CAPTURE: out,
      FOS_E2E_LAYOUT_PORT: process.env.FOS_E2E_LAYOUT_PORT || '5397',
      FOS_E2E_PORT: process.env.FOS_E2E_PORT || '5396',
    },
  });
  console.log(`capture-founderos: captures in ${out}; Playwright output in ${output}. Next: node scripts/fos/parity/pairs.mjs${out === PARITY_DIR ? '' : ` --dir ${out}`}`);
  return res.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
