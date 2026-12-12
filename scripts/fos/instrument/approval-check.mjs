#!/usr/bin/env node
// approval-check (spec/v3/workstreams/B-brain.md B-06, SPEC D58): P3
// Instrument work merges only once Brody has approved the look-dev sheet.
// Reads research/v3-canvas/lookdev/APPROVALS.md and passes only when its
// record says APPROVED, by Brody, on an absolute date, for the sheet that is
// on disk now (its sha256 matches sheet.png, so a re-rendered sheet needs a
// fresh approval), with any changes he asked for marked done. A missing,
// pending or malformed record fails. Prototype work goes on meanwhile; this
// check sits in the P3 gate.
//
// Usage: node scripts/fos/instrument/approval-check.mjs [APPROVALS.md] [sheet.png]
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const DEFAULT_RECORD = join(REPO, 'research', 'v3-canvas', 'lookdev', 'APPROVALS.md');
export const DEFAULT_SHEET = join(REPO, 'research', 'v3-canvas', 'lookdev', 'sheet.png');

/** The record's `| Field | Value |` rows, by lower-cased field name. */
export function parseRecord(text) {
  const fields = {};
  for (const line of text.split('\n')) {
    const m = /^\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*$/.exec(line);
    if (!m || /^-+$/.test(m[1]) || m[1].toLowerCase() === 'field') continue;
    fields[m[1].toLowerCase()] = m[2].replace(/`/g, '').trim();
  }
  return fields;
}

/** Check a record against a sheet. Returns { ok, reasons }. */
export function check(recordPath = DEFAULT_RECORD, sheetPath = DEFAULT_SHEET) {
  const reasons = [];
  if (!existsSync(recordPath)) return { ok: false, reasons: [`no approval record at ${recordPath}`] };
  const f = parseRecord(readFileSync(recordPath, 'utf8'));
  const status = (f.status ?? '').toUpperCase();
  if (!status) reasons.push('the record has no Status row');
  else if (status !== 'APPROVED') reasons.push(`Status is ${status}, not APPROVED: Brody hasn't approved the look-dev sheet (D58)`);
  if ((f['approved by'] ?? '').toLowerCase() !== 'brody') reasons.push(`Approved by is "${f['approved by'] ?? ''}", not Brody`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date ?? '')) reasons.push(`Date "${f.date ?? ''}" is not an absolute date (YYYY-MM-DD)`);
  const changes = (f['changes asked'] ?? '').trim().toLowerCase();
  const changesDone = (f['changes done'] ?? '').trim().toLowerCase();
  if (changes && changes !== 'none' && changesDone !== 'yes') reasons.push('Brody asked for changes and Changes done is not "yes"');
  if (!existsSync(sheetPath)) reasons.push(`no sheet at ${sheetPath}`);
  else {
    const sha = createHash('sha256').update(readFileSync(sheetPath)).digest('hex');
    if ((f['sheet sha256'] ?? '') !== sha) reasons.push(`Sheet sha256 ${f['sheet sha256'] || '(none)'} doesn't match sheet.png (${sha}): the approval is for a different sheet`);
  }
  return { ok: reasons.length === 0, reasons };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [rec, sheet] = process.argv.slice(2);
  const r = check(rec ? resolve(rec) : DEFAULT_RECORD, sheet ? resolve(sheet) : DEFAULT_SHEET);
  if (!r.ok) {
    for (const x of r.reasons) console.error(`approval-check: ${x}`);
    process.exit(1);
  }
  console.log('approval-check: ok (Brody approved this look-dev sheet)');
}
