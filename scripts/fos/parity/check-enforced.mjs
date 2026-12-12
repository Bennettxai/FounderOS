#!/usr/bin/env node
// W16-10: fail the gate when a parity record due by a phase is still pending (W16 §3.5).
//
//   node scripts/fos/parity/check-enforced.mjs --phase p4 [--dir web/tests/e2e/layout/records]
//
// A record is due in its own phase: the owning workstream flips it to "enforced"
// (in records/<screen>.src.json, then gen-records.mjs) in the commit that lands the
// screen. Records due later are listed as pending, which is fine.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECORDS_DIR, harness } from './lib.mjs';

export async function checkEnforced(phase, dir = RECORDS_DIR) {
  const { loadRecords, phaseNumber } = await harness();
  const n = phaseNumber(phase);
  const records = loadRecords(dir);
  const late = records.filter((r) => r.status === 'pending' && phaseNumber(r.phase) <= n);
  const enforced = records.filter((r) => r.status === 'enforced');
  const later = records.filter((r) => r.status === 'pending' && phaseNumber(r.phase) > n);
  return { ok: late.length === 0, late, enforced, later, total: records.length };
}

async function main(argv) {
  const i = argv.indexOf('--phase');
  const phase = i >= 0 ? argv[i + 1] : undefined;
  const d = argv.indexOf('--dir');
  if (!phase) {
    console.error('usage: check-enforced.mjs --phase pN [--dir DIR]');
    return 2;
  }
  const r = await checkEnforced(phase, d >= 0 ? resolve(argv[d + 1]) : RECORDS_DIR);
  const list = (xs) => xs.map((x) => `${x.screen} (${x.owner}, ${x.phase})`).join(', ') || 'none';
  console.log(`check-enforced ${phase.toUpperCase()}: ${r.total} records; enforced: ${list(r.enforced)}; pending, due later: ${list(r.later)}`);
  if (!r.ok) {
    console.error(`check-enforced ${phase.toUpperCase()}: FAIL, still pending though due by ${phase.toUpperCase()}: ${list(r.late)}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`check-enforced: ${e.message}`);
      process.exit(2);
    },
  );
}
