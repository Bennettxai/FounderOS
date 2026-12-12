import { describe, expect, it } from 'vitest';
import { buildForest, countSource, fileTree, findFile, isEmptyBrain, recentIngests, slugOf } from '../../src/modules/brain/files-model';
import type { BrainNode, BrainStats, Ingest } from '../../src/modules/brain/api';

/** M07-U07: the Files tab's pure helpers. */
const node = (id: string, parent: string | null, count = 0, name = id): BrainNode => ({ id, slug: id.replace('n:', ''), name, kind: 'unit', parent_id: parent, signal_count: count });
const stats = (signals: number | null): BrainStats => ({ signals, contexts: signals, entities: null, edges: null, memories: null, claims_pending: null });

describe('buildForest', () => {
  it('builds the tree from parent_id, sorted by name, with signal counts', () => {
    const f = buildForest([node('n:root', null, 3, 'Company'), node('n:sales', 'n:root', 2, 'Sales'), node('n:finance', 'n:root', 1, 'Finance'), node('n:lost', 'n:gone', 0, 'Lost')]);
    expect(f.map((x) => x.name)).toEqual(['Company', 'Lost']);
    expect(f[0].children?.map((x) => x.name)).toEqual(['Finance', 'Sales']);
    expect(f[0].badge).toBe(3);
    expect(f[0].kind).toBe('folder');
  });
  it('never loops on a cycle', () => {
    const f = buildForest([node('n:a', 'n:b'), node('n:b', 'n:a'), node('n:c', null)]);
    expect(f.map((x) => x.id)).toEqual(['n:c']);
  });
  it('finds slugs and files', () => {
    expect(slugOf([node('n:sales', null)], 'n:sales')).toBe('sales');
    expect(slugOf([], null)).toBeNull();
    const files = [{ name: 'd', path: 'p/d', is_dir: true, size: 0, children: [{ name: 'a.md', path: 'p/d/a.md', is_dir: false, size: 3 }] }];
    expect(fileTree(files)[0].children?.[0]).toMatchObject({ id: 'p/d/a.md', kind: 'file' });
    expect(findFile(files, 'p/d/a.md')?.name).toBe('a.md');
  });
});

describe('honest counts', () => {
  it('says Not reported for a failed read, never 0', () => {
    expect(countSource(null)).toBe('Not reported');
    expect(countSource(undefined)).toBe('Not reported');
    expect(countSource(0)).toBe('from the brain');
  });
  it('calls the brain empty only when it really is', () => {
    expect(isEmptyBrain(stats(0), [node('n:r', null, 0)], [])).toBe(true);
    expect(isEmptyBrain(stats(null), [], [])).toBe(false);
    expect(isEmptyBrain(stats(2), [], [])).toBe(false);
    expect(isEmptyBrain(stats(0), [], [{ id: 'x' } as Ingest])).toBe(false);
    expect(isEmptyBrain(undefined, [], [])).toBe(false);
  });
  it('summarises the last five ingests', () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ title: `T${i}`, kind: 'text', status: 'indexed', error_message: null }) as unknown as Ingest);
    expect(recentIngests(rows).split('; ')).toHaveLength(5);
    expect(recentIngests([])).toBe('none');
  });
});
