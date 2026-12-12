#!/usr/bin/env node
// s22-tm-check (S-TM-01 to S-TM-03, later S-D-01): the FounderOS 2.2
// sections of docs/security/THREAT-MODEL.md stay honest.
//
// Each 2.2 section has one table with the columns | # | Threat | Control |
// Items | Test |. The check fails when:
//   - a section is missing, or misses one of its row ids, or has an unknown
//     or repeated id, or lacks the text its item requires (SECTIONS below);
//   - a row names no control, no item or no test;
//   - a test named outside a "planned Pn:" marker doesn't exist in the repo
//     (a Go test is a func in a *_test.go file; a test file is named by its
//     repo path, optionally "path › title", and the title must be in it);
//   - a "planned Pn:" marker is still there at the gate of Pn or later
//     (s22-phase.mjs: FOS22_PHASE, else the newest fos22-p<n> tag). From the
//     P6 gate on no planned row is left (S-D-01).
//
//   node scripts/fos/s22-tm-check.mjs [--phase Pn] [--doc <file>]
//
// Exit 1 with every failure, one per line.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PHASES, ROOT, currentPhase, phaseIndex, reached } from './s22-phase.mjs';

export const DOC = 'docs/security/THREAT-MODEL.md';
export const COLUMNS = ['#', 'Threat', 'Control', 'Items', 'Test'];

const ids = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);

/** The 2.2 sections: heading text after "## <n>. ", the row ids, and text each must carry. */
export const SECTIONS = [
  {
    key: 'harness',
    item: 'S-TM-01',
    heading: '2.2: local agent harnesses',
    ids: ids('H', 11),
    required: ['**The asset.**', '**The actor.**', '**Known limits.**', 'Q-S-2', 'D59', 'TOKEN_ENCRYPTION_KEY'],
  },
  {
    key: 'importer',
    item: 'S-TM-02',
    heading: '2.2: the importer',
    ids: ids('I', 10),
    required: ['**The asset.**', '**The actor.**', '**Never read.**', 'never-read.json'],
  },
  {
    key: 'sharing',
    item: 'S-TM-03',
    heading: '2.2: sharing',
    ids: ids('SH', 14),
    required: ['**D55', '300 s', '**The reach rule.**', 'FOS_SHARE_REACH', 'FOS_SHARE_UNREVIEWED_OK'],
  },
  {
    key: 'browser',
    item: 'S-E-01 to S-E-03',
    heading: '2.2: the local browser view',
    ids: ids('E', 3),
    required: ['persist:fos-local-browser'],
  },
];

/** The lines of the "## <n>. <heading>" section, up to the next "## ", or null. */
export function sectionLines(md, heading) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => /^## \d+\. /.test(l) && l.replace(/^## \d+\. /, '').startsWith(heading));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start, end);
}

/** Cells of one markdown table row; a | inside backticks or escaped as \| stays in its cell. */
export function splitRow(line) {
  const cells = [];
  let cur = '';
  let code = false;
  const s = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '`') {
      code = !code;
      cur += c;
    } else if (c === '|' && !code) {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

const TEST_FILE = /^([\w.\/-]+(?:\.(?:test|spec)\.(?:ts|tsx|mjs|js|cjs)|_test\.go))(?:\s+›\s+(.+))?$/;

/** The tests a piece of a Test cell names: Go funcs and test files (by repo path). */
export function refsIn(text) {
  const refs = [];
  for (const m of text.matchAll(/`([^`]+)`/g)) {
    const tok = m[1].trim();
    if (/^(?:Test|Fuzz)[A-Z0-9]\w*$/.test(tok)) refs.push({ kind: 'go', name: tok, text: tok });
    else {
      const f = TEST_FILE.exec(tok);
      if (f) refs.push({ kind: f[1].includes('/') ? 'file' : 'bare', path: f[1], sub: f[2]?.trim(), text: tok });
    }
  }
  return refs;
}

/** A Test cell split at its "planned Pn:" markers: [{phase: null|'Pn', text}]. */
export function segments(cell) {
  const parts = cell.split(/planned\s+(P\d)\s*:/i);
  const out = [{ phase: null, text: parts[0] }];
  for (let i = 1; i < parts.length; i += 2) out.push({ phase: parts[i].toUpperCase(), text: parts[i + 1] ?? '' });
  return out;
}

/** Answers whether a named test exists in the repo at root. */
export function repoResolver(root = ROOT) {
  const cache = new Map();
  return (ref) => {
    const key = ref.text;
    if (cache.has(key)) return cache.get(key);
    let ok;
    if (ref.kind === 'go') {
      const r = spawnSync('git', ['grep', '-q', '--untracked', '-E', `^func ${ref.name}\\(`, '--', '*_test.go'], { cwd: root });
      ok = r.status === 0;
    } else {
      const p = path.join(root, ref.path);
      ok = fs.existsSync(p) && (!ref.sub || fs.readFileSync(p, 'utf8').includes(ref.sub));
    }
    cache.set(key, ok);
    return ok;
  };
}

/**
 * Check the 2.2 sections of a threat model.
 * phase: the gate the doc is held to ('P0' to 'P7', or null before any gate).
 * resolve: (ref) => bool, whether a named test exists.
 */
export function checkDoc(md, { phase = null, resolve = repoResolver() } = {}) {
  const errors = [];
  const rows = [];
  for (const sec of SECTIONS) {
    const where = `${sec.item} "${sec.heading}"`;
    const lines = sectionLines(md, sec.heading);
    if (!lines) {
      errors.push(`${where}: section missing (a "## <n>. ${sec.heading}..." heading)`);
      continue;
    }
    const body = lines.join('\n');
    for (const r of sec.required) if (!body.includes(r)) errors.push(`${where}: missing required text ${JSON.stringify(r)}`);

    const seen = new Set();
    for (const line of lines.filter((l) => l.trim().startsWith('|'))) {
      const cells = splitRow(line);
      if (cells.every((c) => /^:?-{3,}:?$/.test(c))) continue;
      if (cells.join('|') === COLUMNS.join('|')) continue;
      if (cells.length !== COLUMNS.length) {
        errors.push(`${where}: a row with ${cells.length} cells, not ${COLUMNS.length} (${COLUMNS.join(', ')}): ${line.trim().slice(0, 80)}`);
        continue;
      }
      const [id, threat, control, items, test] = cells;
      const at = `${sec.item} ${id || '(no id)'}`;
      if (!sec.ids.includes(id)) errors.push(`${at}: not one of this section's ids (${sec.ids[0]} to ${sec.ids.at(-1)})`);
      else if (seen.has(id)) errors.push(`${at}: repeated`);
      seen.add(id);
      if (!threat) errors.push(`${at}: names no threat`);
      if (!control) errors.push(`${at}: names no control`);
      if (!items) errors.push(`${at}: names no item`);

      const segs = segments(test);
      const all = segs.flatMap((s) => refsIn(s.text));
      for (const r of all.filter((x) => x.kind === 'bare')) errors.push(`${at}: name test file ${r.text} by its repo path`);
      if (!all.length) errors.push(`${at}: names no test (a Go test or a test file by its repo path, in backticks)`);
      if (/planned(?!\s+P\d\s*:)/i.test(test)) errors.push(`${at}: "planned" needs a phase, as "planned P2:"`);
      const row = { section: sec.key, id, planned: [], built: [] };
      for (const s of segs) {
        const refs = refsIn(s.text);
        if (s.phase === null) {
          row.built.push(...refs);
          for (const r of refs) if (!resolve(r)) errors.push(`${at}: test ${r.text} doesn't exist in the repo (mark it "planned Pn:" until it's built)`);
          continue;
        }
        if (phaseIndex(s.phase) < 0) errors.push(`${at}: planned ${s.phase} is not one of ${PHASES.join(', ')}`);
        if (!refs.length) errors.push(`${at}: planned ${s.phase} names no test`);
        if (reached(s.phase, phase)) errors.push(`${at}: still planned ${s.phase} at the ${phase} gate (${refs.map((r) => r.text).join(', ')})`);
        row.planned.push({ phase: s.phase, refs });
      }
      rows.push(row);
    }
    for (const id of sec.ids) if (!seen.has(id)) errors.push(`${where}: row ${id} missing`);
  }
  return { ok: errors.length === 0, errors, rows };
}

function main(argv) {
  let phase;
  let doc = path.join(ROOT, DOC);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--phase') phase = argv[++i];
    else if (argv[i] === '--doc') doc = path.resolve(argv[++i]);
    else {
      console.error('usage: s22-tm-check.mjs [--phase Pn] [--doc <file>]');
      return 2;
    }
  }
  if (phase !== undefined && phaseIndex(phase) < 0) {
    console.error(`s22-tm-check: --phase ${phase} is not one of ${PHASES.join(', ')}`);
    return 2;
  }
  phase = phase === undefined ? currentPhase() : PHASES[phaseIndex(phase)];
  const r = checkDoc(fs.readFileSync(doc, 'utf8'), { phase });
  for (const e of r.errors) console.error(`s22-tm-check: ${e}`);
  if (!r.ok) return 1;
  const planned = r.rows.filter((x) => x.planned.length).length;
  console.log(`s22-tm-check: ok (${SECTIONS.length} sections, ${r.rows.length} rows, ${planned} with planned tests; held to ${phase ?? 'no gate yet'})`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
