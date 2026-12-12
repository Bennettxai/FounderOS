import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { GraphPayload } from '@/graph/types';

/**
 * W06-02: the Brain fixtures come from one seeded generator. Node counts are
 * exactly 230, 530 and 1,000, and two runs give byte-identical files (the
 * committed files are a third run).
 */
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/graph');
const GEN = path.join(DIR, 'make-brain-fixtures.mjs');
const NAMES = ['brain-230.json', 'brain-530.json', 'brain-1000.json'] as const;
const tmp: string[] = [];
afterAll(() => tmp.forEach((d) => rmSync(d, { recursive: true, force: true })));

function generate(): Record<string, string> {
  const out = mkdtempSync(path.join(tmpdir(), 'fos-brain-fx-'));
  tmp.push(out);
  execFileSync(process.execPath, [GEN, out], { stdio: 'pipe' });
  return Object.fromEntries(NAMES.map((n) => [n, readFileSync(path.join(out, n), 'utf8')]));
}

describe('brain fixtures', () => {
  const a = generate();
  const b = generate();
  const committed = Object.fromEntries(NAMES.map((n) => [n, readFileSync(path.join(DIR, n), 'utf8')]));

  it('has exactly 230, 530 and 1,000 nodes', () => {
    const counts = NAMES.map((n) => (JSON.parse(committed[n]) as GraphPayload).nodes.length);
    expect(counts).toEqual([230, 530, 1000]);
  });

  it('writes byte-identical files on two runs, equal to the committed ones', () => {
    for (const n of NAMES) {
      expect(a[n] === b[n], `${n}: two runs differ`).toBe(true);
      expect(a[n] === committed[n], `${n}: the committed file is stale; run make-brain-fixtures.mjs`).toBe(true);
    }
  });

  it('keeps the rest caps and the view shapes', () => {
    const p530 = JSON.parse(committed['brain-530.json']) as GraphPayload;
    expect(p530.meta.view).toBe('brain');
    const depts = p530.nodes.filter((n) => n.kind === 'department');
    expect(depts).toHaveLength(8);
    for (const d of depts) {
      const agents = p530.nodes.filter((n) => n.kind === 'agent' && n.parent_id === d.id);
      const files = p530.nodes.filter((n) => n.kind === 'knowledge_page' && n.data.placement === 'canopy' && n.data.department_id === d.id.slice('department:'.length));
      expect(agents.length).toBeLessThanOrEqual(6);
      expect(files.length).toBeLessThanOrEqual(24);
    }
    const coreDots = p530.nodes.filter((n) => n.kind === 'knowledge_folder' || (n.kind === 'knowledge_page' && n.data.placement === 'core'));
    expect(coreDots.length).toBeLessThanOrEqual(96);
    const p1000 = JSON.parse(committed['brain-1000.json']) as GraphPayload;
    expect(p1000.meta.view).toBe('brain_core');
    expect(p1000.nodes.filter((n) => n.kind === 'knowledge_page').length).toBeLessThanOrEqual(1000);
    expect(p1000.edges.filter((e) => e.kind === 'related' || e.kind === 'cites')).toHaveLength(1500);
    // Every edge lands on a node.
    for (const p of [p530, p1000, JSON.parse(committed['brain-230.json']) as GraphPayload]) {
      const ids = new Set(p.nodes.map((n) => n.id));
      expect(new Set(p.nodes.map((n) => n.id)).size).toBe(p.nodes.length);
      for (const e of p.edges) expect(ids.has(e.source) && ids.has(e.target), `${e.source} -> ${e.target}`).toBe(true);
    }
  });
});
