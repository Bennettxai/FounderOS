#!/usr/bin/env node
// security-docs-check (W01-SEC-13): a commit that changes a file mapped to a
// SEC item (security-docs-map.json) must also change docs/security/THREAT-MODEL.md,
// so the threat model can't fall behind the controls it describes. It also
// checks that the security documents exist.
//
//   node scripts/fos/security-docs-check.mjs --files a b c    one change set
//   node scripts/fos/security-docs-check.mjs --commit <sha>   one commit
//   node scripts/fos/security-docs-check.mjs --range a..b     each commit in a range
//   node scripts/fos/security-docs-check.mjs --since-map      each commit since the map landed (the gate)
//   node scripts/fos/security-docs-check.mjs --docs           the documents exist
//
// Exit 1 with the commit, the files and their items when a check fails.
//
// A map entry may also carry (S-TM-04, FounderOS 2.2):
//   "except": [globs]   files under the entry's glob that it doesn't map (the
//                       2.2 entries leave their tests out, so a test-only
//                       change needs no threat-model edit);
//   "from": "Pn"        the phase whose gate brings the entry's first file.
//                       The entry is mapped from the start; only the no-dead-
//                       globs test waits for that gate (s22-phase.mjs).
//
// A commit that already landed can't gain a threat-model edit. CR79: S
// reviews such a commit against THREAT-MODEL.md, and records the review as a
// row of its "2.2 build review" table (`<hash>` | what changed | the section
// that covers it, or that this review updated). A commit named there, with a
// non-empty section cell, counts as reviewed for --commit, --range and
// --since-map. A change set (--files) is never excused this way.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const MAP_PATH = path.join(here, 'security-docs-map.json');

export function loadMap(file = MAP_PATH) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Whether one map entry maps a file: its glob matches and none of its "except" globs do. */
export function entryMatches(file, entry) {
  return path.matchesGlob(file, entry.glob) && !(entry.except ?? []).some((g) => path.matchesGlob(file, g));
}

/** The mapped files in a change set, each with its items. */
export function mappedHits(files, map) {
  const hits = [];
  for (const f of files) {
    const items = new Set();
    for (const m of map.map) if (entryMatches(f, m)) m.items.forEach((i) => items.add(i));
    if (items.size) hits.push({ file: f, items: [...items] });
  }
  return hits;
}

/** One change set: ok unless a mapped file changed without the threat model. */
export function checkChange(files, map) {
  const set = files.map((f) => f.trim()).filter(Boolean);
  const hits = mappedHits(set, map);
  const touched = set.includes(map.doc);
  return { ok: hits.length === 0 || touched, hits, touched };
}

/** The security documents that are missing under root. */
export function missingDocs(map, root = ROOT) {
  return map.docs.filter((d) => !fs.existsSync(path.join(root, d)));
}

export const REVIEW_HEADING = '2.2 build review';

/**
 * The commits the threat model's "2.2 build review" table records as
 * reviewed: each row's first cell is a backticked hash (7 to 40 hex) and its
 * third names the section that covers the change. Rows without one are ignored.
 */
export function reviewedCommits(md) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => /^## /.test(l) && l.includes(REVIEW_HEADING));
  if (start < 0) return [];
  const out = [];
  for (let i = start + 1; i < lines.length && !/^## /.test(lines[i]); i++) {
    const m = /^\|\s*`([0-9a-f]{7,40})`\s*\|([^|]*)\|([^|]*)\|/.exec(lines[i]);
    if (m && m[2].trim() && /§\s*\d/.test(m[3])) out.push(m[1]);
  }
  return out;
}

/** Whether a commit sha is named in the review table. */
export function isReviewed(sha, reviewed) {
  return reviewed.some((h) => sha.toLowerCase().startsWith(h));
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
const filesOf = (sha) => git('show', '--no-renames', '--name-only', '--format=', sha).split('\n').filter(Boolean);
const commitsIn = (range) => git('rev-list', '--reverse', '--no-merges', range).split('\n').filter(Boolean);

function report(label, r) {
  if (r.ok) return true;
  console.error(`security-docs-check: ${label} changes files mapped to SEC items without touching ${loadMap().doc}:`);
  for (const h of r.hits) console.error(`  ${h.file}  (${h.items.join(', ')})`);
  return false;
}

function main(argv) {
  const map = loadMap();
  const docPath = path.join(ROOT, map.doc);
  const reviewed = fs.existsSync(docPath) ? reviewedCommits(fs.readFileSync(docPath, 'utf8')) : [];
  const checkCommit = (sha) => {
    const r = checkChange(filesOf(sha), map);
    return r.ok || !isReviewed(sha, reviewed) ? r : { ...r, ok: true, reviewed: true };
  };
  const [flag, ...rest] = argv;
  let ok = true;
  switch (flag) {
    case '--files':
      ok = report('the change', checkChange(rest, map));
      break;
    case '--commit':
      ok = report(rest[0], checkCommit(git('rev-parse', rest[0]).trim()));
      break;
    case '--range':
    case '--since-map': {
      let range = rest[0];
      if (flag === '--since-map') {
        const added = git('log', '--diff-filter=A', '--format=%H', '--', path.relative(ROOT, MAP_PATH)).trim().split('\n').filter(Boolean).pop();
        if (!added) {
          console.log('security-docs-check: the map is not committed yet; nothing to check');
          return 0;
        }
        range = `${added}^..HEAD`;
      }
      const commits = commitsIn(range);
      let excused = 0;
      for (const c of commits) {
        const r = checkCommit(c);
        if (r.reviewed) excused++;
        ok = report(c.slice(0, 10), r) && ok;
      }
      if (ok) console.log(`security-docs-check: ok (${commits.length} commits in ${range}${excused ? `, ${excused} by the threat model's ${REVIEW_HEADING} table` : ''})`);
      break;
    }
    case '--docs': {
      const missing = missingDocs(map);
      for (const d of missing) console.error(`security-docs-check: missing ${d}`);
      ok = missing.length === 0;
      if (ok) console.log(`security-docs-check: ok (${map.docs.length} documents)`);
      break;
    }
    default:
      console.error('usage: security-docs-check.mjs --files <f...> | --commit <sha> | --range <a..b> | --since-map | --docs');
      return 2;
  }
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
