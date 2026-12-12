// s22-phase (S-TM-01 to S-TM-04): which FounderOS 2.2 phase gate the S
// checks hold the repo to. Shared by s22-tm-check.mjs (a "planned Pn" row
// fails from the gate of Pn on) and security-docs-check.test.mjs (a map entry
// marked "from": "Pn" may match no file until the gate of Pn).
//
// The phase is FOS22_PHASE when set (the gate of Pn runs with FOS22_PHASE=Pn,
// before the fos22-pn tag exists). Otherwise it is the newest fos22-p<n> tag,
// the last gate that passed. With neither, no 2.2 gate has run and the answer
// is null, which holds nothing to a phase.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');

/** P0 to P7, SPEC §5. */
export const PHASES = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'];

/** 0 to 7 for "P0" to "P7" (any case), or -1 for anything else. */
export function phaseIndex(p) {
  return PHASES.indexOf(String(p ?? '').trim().toUpperCase());
}

/** The newest phase among tags named fos22-p<n>, or null. */
export function phaseFromTags(tags) {
  let best = -1;
  for (const t of tags) {
    const m = /^fos22-p(\d)$/.exec(String(t).trim());
    if (m && Number(m[1]) < PHASES.length) best = Math.max(best, Number(m[1]));
  }
  return best < 0 ? null : PHASES[best];
}

/** FOS22_PHASE, else the newest fos22 tag, else null. Throws on a bad FOS22_PHASE. */
export function currentPhase({ env = process.env, root = ROOT } = {}) {
  if (env.FOS22_PHASE) {
    if (phaseIndex(env.FOS22_PHASE) < 0) throw new Error(`FOS22_PHASE=${env.FOS22_PHASE} is not one of ${PHASES.join(', ')}`);
    return PHASES[phaseIndex(env.FOS22_PHASE)];
  }
  let tags = [];
  try {
    tags = execFileSync('git', ['tag', '-l', 'fos22-p*'], { cwd: root, encoding: 'utf8' }).split('\n');
  } catch {
    tags = [];
  }
  return phaseFromTags(tags);
}

/** True when the gate of `due` has been reached at phase `now` (null reaches nothing). */
export function reached(due, now) {
  const d = phaseIndex(due);
  return d >= 0 && now != null && phaseIndex(now) >= d;
}
