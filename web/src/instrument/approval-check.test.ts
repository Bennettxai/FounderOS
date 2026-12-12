// B-06 (spec/v3/workstreams/B-brain.md, SPEC D58): scripts/fos/instrument/approval-check.mjs fails
// on a missing or pending record, and passes only on Brody's approval of the
// sheet that is on disk.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs script with no type declarations.
import { check, DEFAULT_RECORD, DEFAULT_SHEET, parseRecord } from '../../../scripts/fos/instrument/approval-check.mjs';

type Result = { ok: boolean; reasons: string[] };
const run = (rec: string, sheet: string) => check(rec, sheet) as Result;

let dir = '';
let sheet = '';
let sha = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'approval-'));
  sheet = path.join(dir, 'sheet.png');
  writeFileSync(sheet, Buffer.from('a sheet'));
  sha = createHash('sha256').update(readFileSync(sheet)).digest('hex');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const record = (rows: Record<string, string>) => {
  const p = path.join(dir, 'APPROVALS.md');
  writeFileSync(p, ['# Approval', '', '| Field | Value |', '|---|---|', ...Object.entries(rows).map(([k, v]) => `| ${k} | ${v} |`), ''].join('\n'));
  return p;
};
const approved = () => ({ Status: 'APPROVED', 'Approved by': 'Brody', Date: '2026-12-12', 'Sheet sha256': sha, 'Changes asked': 'none', 'Changes done': 'n/a' });

describe('approval-check (B-06)', () => {
  it('fails when the record is missing', () => {
    const r = run(path.join(dir, 'nope.md'), sheet);
    expect(r.ok).toBe(false);
    expect(r.reasons[0]).toMatch(/no approval record/);
  });

  it('fails while the record is PENDING', () => {
    const r = run(record({ ...approved(), Status: 'PENDING', 'Approved by': '', Date: '' }), sheet);
    expect(r.ok).toBe(false);
    expect(r.reasons.join('\n')).toMatch(/PENDING/);
  });

  it('fails on a malformed record (no Status row)', () => {
    const { Status: _s, ...rest } = approved();
    void _s;
    expect(run(record(rest), sheet).ok).toBe(false);
  });

  it('passes on Brody’s approval of this sheet', () => {
    expect(run(record(approved()), sheet)).toEqual({ ok: true, reasons: [] });
  });

  it('fails when the approval is for a different sheet', () => {
    writeFileSync(sheet, Buffer.from('a re-rendered sheet'));
    expect(run(record(approved()), sheet).reasons.join('\n')).toMatch(/doesn't match/);
  });

  it('fails when someone other than Brody approved, or the date is relative', () => {
    expect(run(record({ ...approved(), 'Approved by': 'the coordinator' }), sheet).ok).toBe(false);
    expect(run(record({ ...approved(), Date: 'yesterday' }), sheet).ok).toBe(false);
  });

  it('fails while changes Brody asked for are not done', () => {
    expect(run(record({ ...approved(), 'Changes asked': 'Brighter idle rings', 'Changes done': 'no' }), sheet).ok).toBe(false);
    expect(run(record({ ...approved(), 'Changes asked': 'Brighter idle rings', 'Changes done': 'yes' }), sheet).ok).toBe(true);
  });

  it('the repo record passes exactly when it says APPROVED (it fails while Brody’s approval is pending)', () => {
    const f = parseRecord(readFileSync(DEFAULT_RECORD, 'utf8')) as Record<string, string>;
    const r = check(DEFAULT_RECORD, DEFAULT_SHEET) as Result;
    if ((f.status ?? '').toUpperCase() !== 'APPROVED') expect(r.ok).toBe(false);
    else expect(r).toEqual({ ok: true, reasons: [] });
  });
});
