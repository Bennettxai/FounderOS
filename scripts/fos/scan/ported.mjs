// ported for security-scan (S-X-02, S-H-17, S §7.3, SPEC run rule 2): code
// ported from Paradev or Orca keeps its licence header, at the pinned commit,
// with a THIRD_PARTY_NOTICES.md row, and nothing is ported from the parts of
// Paradev that are never ported (S §3 H9).
//
// A port is any line in a code file that names a source repo from
// scripts/fos/ported-paths.json followed by a commit ("Ported from
// https://github.com/ParadevAI/Paradev at 0d1dedac,", "After ParadevAI/Paradev
// at ..."). The block is that line and the next PORT_BLOCK_LINES lines. Each
// block must:
//   - name the pinned commit (a prefix of it, 7 or more hex characters);
//   - name an original path (packages/... or apps/...), never one under
//     never_ported (packages/agent-setup, the host service's tunnel, apps/relay);
//   - name MIT, the copyright line ("Copyright (c) ...") and FounderOS's changes;
// and its file must sit in a folder ported-paths.json lists and be covered by
// a row of the notices' "## Ported source" table whose commit is the pinned
// one and whose licence is MIT. Every listed folder must hold a port, and
// every notices row's files must exist, so neither list goes stale. Data
// files (JSON, UPSTREAM records) are not code and aren't read.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const CODE_FILE = /\.(ts|tsx|js|mjs|cjs|go|svelte|css|sh|py)$/;
export const PORT_BLOCK_LINES = 6;
export const REPO_TOP = /^(desktop|web|services|scripts|contracts|workers|frontend|src|deploy)\//;
// The scanner and its own fixtures name the repos on purpose.
export const SELF = ['scripts/fos/scan/ported.mjs', 'scripts/fos/scan/ported.test.mjs'];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** owner/name of a GitHub URL. */
const slug = (repo) => repo.replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '');

/** Every port block in a file's text: { source, line, commit, original, text }. */
export function portBlocks(text, sources) {
  const lines = text.split('\n');
  const out = [];
  for (const [name, src] of Object.entries(sources)) {
    const re = new RegExp(esc(slug(src.repo)), 'i');
    const claim = new RegExp(`\\b(?:ported|port|after|adapted|copied|derived|from)\\b[^\\n]*${esc(slug(src.repo))}`, 'i');
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      const block = lines.slice(i, i + 1 + PORT_BLOCK_LINES).join('\n');
      // A commit right after the repo, maybe on the next line ("at\n// 0d1dedac").
      const m = new RegExp(`${esc(slug(src.repo))}(?:\\s+at|@)?[\\s/]*?([0-9a-f]{7,40})\\b`, 'i').exec(block.replace(/\n\s*(?:\/\/|#|\*)\s?/g, ' '));
      if (!m && !claim.test(lines[i])) continue; // a mention, not a port
      const original = [...block.matchAll(/\b((?:packages|apps)\/[\w@./-]+)/g)].map((x) => x[1].replace(/[.,;)]+$/, ''));
      out.push({ source: name, line: i + 1, commit: m ? m[1].toLowerCase() : null, original, text: block });
      i += PORT_BLOCK_LINES; // one block per header
    }
  }
  return out;
}

/** The "## Ported source" table: [{ paths, commit, licence }]. */
export function noticeRows(md) {
  const start = md.indexOf('## Ported source');
  if (start < 0) return [];
  const rest = md.slice(start + 1);
  const end = rest.search(/\n## /);
  const table = end < 0 ? rest : rest.slice(0, end);
  return table
    .split('\n')
    .filter((l) => l.startsWith('| `'))
    .map((l) => {
      const cells = l.split('|').map((c) => c.trim());
      return {
        // Repo paths only: a shorthand like `importer/preview.ts` names no file.
        paths: [...cells[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((p) => REPO_TOP.test(p)),
        commit: (cells[3] || '').replace(/`/g, ''),
        licence: cells[5] || '',
      };
    });
}

function covers(entry, file) {
  if (entry.endsWith('/**')) return file.startsWith(entry.slice(0, -2));
  return file === entry;
}

const inFolder = (folder, file) => (folder.endsWith('/**') ? file.startsWith(folder.slice(0, -2)) : path.posix.dirname(file) === folder);

/**
 * The check. `files` are repo-relative paths; `read(rel)` returns text or
 * null; `exists(rel)` for notices rows. Returns { findings, ports }.
 */
export function checkPorted({ config, files, read, notices, exists }) {
  const findings = [];
  const ports = [];
  const pinned = (name) => config.sources[name]?.commit || null;
  const rows = noticeRows(notices);
  if (!rows.length) findings.push('THIRD_PARTY_NOTICES.md has no "## Ported source" rows');
  for (const rel of files) {
    if (!CODE_FILE.test(rel) || SELF.includes(rel)) continue;
    const text = read(rel);
    if (text == null || text.includes('\0')) continue;
    for (const b of portBlocks(text, config.sources)) {
      ports.push({ file: rel, ...b });
      const where = `${rel}:${b.line}`;
      const pin = pinned(b.source);
      if (!pin) findings.push(`${where}: ported from ${b.source}, which has no pinned commit in ported-paths.json`);
      else if (!b.commit) findings.push(`${where}: the header names no commit (want ${pin.slice(0, 8)})`);
      else if (!pin.startsWith(b.commit) || b.commit.length < 7) findings.push(`${where}: ported from ${b.source} at ${b.commit}, not the pinned ${pin.slice(0, 8)}`);
      if (!b.original.length) findings.push(`${where}: the header names no original path (packages/... or apps/...)`);
      for (const o of b.original) {
        const bad = config.never_ported.find((n) => o === n || o.startsWith(`${n}/`));
        if (bad) findings.push(`${where}: ported from ${o}, under ${bad}, which is never ported (S-H-17: it writes into harness configs, puts scripts first on PATH, or opens a relay or tunnel)`);
      }
      if (!/\bMIT\b/.test(b.text)) findings.push(`${where}: the header doesn't name the MIT licence`);
      if (!/Copyright \(c\)/i.test(b.text)) findings.push(`${where}: the header has no copyright line`);
      if (!/FounderOS change/i.test(text)) findings.push(`${where}: no line names FounderOS's changes`);
      if (!config.paths.some((f) => inFolder(f, rel))) findings.push(`${where}: a port outside the folders scripts/fos/ported-paths.json lists`);
      const row = rows.find((r) => r.paths.some((p) => covers(p, rel)));
      if (!row) findings.push(`${where}: no THIRD_PARTY_NOTICES.md "Ported source" row covers this file`);
      else {
        if (!pin || !pin.startsWith(row.commit) || row.commit.length < 7) findings.push(`${where}: its notices row names commit ${row.commit || '(none)'}, not the pinned one`);
        if (row.licence !== config.sources[b.source]?.licence) findings.push(`${where}: its notices row names licence ${row.licence || '(none)'}, not ${config.sources[b.source]?.licence}`);
      }
    }
  }
  for (const f of config.paths) if (!ports.some((p) => inFolder(f, p.file))) findings.push(`ported-paths.json lists ${f}, which holds no ported file now; remove it`);
  for (const r of rows) for (const p of r.paths) if (!p.endsWith('/**') && !exists(p)) findings.push(`THIRD_PARTY_NOTICES.md names ${p}, which doesn't exist`);
  return { findings, ports };
}

/** The scan over the repo: tracked and new (not ignored) files. */
export function portedScan({ root }) {
  const config = JSON.parse(readFileSync(path.join(root, 'scripts/fos/ported-paths.json'), 'utf8'));
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 256 << 20 }).split('\0').filter(Boolean);
  const read = (rel) => {
    try {
      return readFileSync(path.join(root, rel), 'utf8');
    } catch {
      return null; // deleted in the work tree
    }
  };
  return checkPorted({ config, files: [...new Set(files)], read, notices: readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8'), exists: (rel) => existsSync(path.join(root, rel)) });
}
