// B-03 (spec/v3/workstreams/B-brain.md): the Instrument fixtures come from one
// seeded generator, with exact counts, and two runs are byte-identical. The
// files on disk are the generator's output (a stale file fails here).
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs generator with no type declarations.
import { allFixtures, writeFixtures } from './make-instrument-fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
type Doc = { id: string; department: number | null; age_days: number; degree: number; state: string };
type Payload = {
  meta: { nodes: number; creatures?: number; pages_total: number; docs_cap: number };
  departments: { id: string; position: number }[];
  agents?: { id: string; state: string; department_id: string }[];
  skills?: unknown[];
  sources?: unknown[];
  documents: Doc[];
};
type Event = { type: string; at: string; done?: number; total?: number; ingest_id?: string };

const files = (): Record<string, string> => allFixtures();
const parse = (name: string) => JSON.parse(files()[name]) as Payload;
const lines = (name: string) => {
  const text = files()[name];
  return text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Event);
};

describe('instrument fixtures (B-03)', () => {
  it('instrument-530: 530 nodes and 60 creatures, every K7 state present', () => {
    const p = parse('instrument-530.json');
    expect(p.departments).toHaveLength(8);
    expect(p.skills!.length + p.sources!.length + p.documents.length).toBe(530);
    expect(p.meta.nodes).toBe(530);
    expect(p.agents!.length + 1).toBe(60);
    expect(p.meta.creatures).toBe(60);
    expect(new Set(p.agents!.map((a) => a.state))).toEqual(new Set(['idle', 'asleep', 'talking', 'working', 'needs_you', 'error', 'done', 'disabled']));
  });

  it('instrument-1000: 1,000 nodes and 200 creatures', () => {
    const p = parse('instrument-1000.json');
    expect(p.skills!.length + p.sources!.length + p.documents.length).toBe(1000);
    expect(p.agents!.length + 1).toBe(200);
  });

  it('creatures-1000: 1,000 creatures and no nodes', () => {
    const p = parse('creatures-1000.json');
    expect(p.agents!.length + 1).toBe(1000);
    expect(p.meta.nodes).toBe(0);
  });

  it('docs-8169: 8,169 documents, the cap at 1,000, some unmapped', () => {
    const p = parse('docs-8169.json');
    expect(p.documents).toHaveLength(8169);
    expect(p.meta.pages_total).toBe(8169);
    expect(p.meta.docs_cap).toBe(1000);
    expect(new Set(p.documents.map((d) => d.id)).size).toBe(8169);
    expect(p.documents.some((d) => d.department === null)).toBe(true);
  });

  it('k6-ingest: started, progress and writes, then finished, in order and counting up to the total', () => {
    const ev = lines('k6-ingest.ndjson');
    expect(ev[0].type).toBe('ingest.started');
    expect(ev.at(-1)!.type).toBe('ingest.finished');
    expect(ev.filter((e) => e.type === 'knowledge.write')).toHaveLength(120);
    const at = ev.map((e) => Date.parse(e.at));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const progress = ev.filter((e) => e.type === 'ingest.progress').map((e) => e.done!);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(120);
    // Coalesced per ingest per 250 ms (K6, CP-B-1).
    const pt = ev.filter((e) => e.type === 'ingest.progress').map((e) => Date.parse(e.at));
    for (let i = 1; i < pt.length - 1; i++) expect(pt[i] - pt[i - 1]).toBeGreaterThanOrEqual(250);
  });

  it('k6-week: seven days, in time order, only K6 types', () => {
    const ev = lines('k6-week.ndjson');
    const at = ev.map((e) => Date.parse(e.at));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at.at(-1)! - at[0]).toBeLessThan(7 * 86_400_000);
    for (const e of ev) expect(e.type).toMatch(/^(knowledge\.(read|write)|ingest\.(started|progress|finished)|node\.(added|removed)|graph\.changed)$/);
  });

  it('two runs are byte-identical, and the files on disk are the current output', () => {
    const a = files();
    const b = files();
    expect(a).toEqual(b);
    const dir = mkdtempSync(path.join(tmpdir(), 'instrument-fx-'));
    try {
      writeFixtures(dir);
      for (const name of Object.keys(a)) {
        expect(readFileSync(path.join(dir, name), 'utf8')).toBe(a[name]);
        expect(readFileSync(path.join(HERE, name), 'utf8'), `${name} is stale: run node make-instrument-fixtures.mjs`).toBe(a[name]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
