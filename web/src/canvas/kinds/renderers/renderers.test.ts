import { describe, expect, it } from 'vitest';
import { EMBED_SANDBOX, safeEmbedUrl } from './browsers';
import { C_RENDERERS } from './index';
import { ROW_PX, atPath, cell, visibleRange } from './table';
import { describe as describeEntry } from './widget';

describe("C's renderers", () => {
  it('covers its own kinds and the P1 interim ones, once each', () => {
    const kinds = C_RENDERERS.map((r) => r.kind).sort();
    expect(kinds).toEqual(['agent_chat', 'browser_cloud', 'browser_embed', 'browser_local', 'canvas_board', 'computer', 'conductor', 'notes', 'table', 'video', 'widget']);
  });

  it('browser_embed: the exact sandbox, never allow-same-origin (C-51)', () => {
    expect(EMBED_SANDBOX).toBe('allow-scripts allow-forms allow-popups');
    expect(EMBED_SANDBOX).not.toContain('allow-same-origin');
  });

  it('browser_embed: http and https only', () => {
    expect(safeEmbedUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(safeEmbedUrl('http://example.com')).toBe('http://example.com/');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://x.y', 'https://user:pw@example.com', 'not a url', '', undefined]) {
      expect(safeEmbedUrl(bad as string | undefined)).toBeNull();
    }
  });

  it('table: only the rows in view are rendered (10,000 rows)', () => {
    const [a, b] = visibleRange(5000 * ROW_PX, 520, 10_000);
    expect(b - a).toBeLessThan(40);
    expect(a).toBeLessThanOrEqual(5000);
    expect(b).toBeGreaterThan(5000 + 520 / ROW_PX - 1);
    expect(visibleRange(0, 520, 3)).toEqual([0, 3]);
  });

  it('table: rows at a dotted path; cells as text', () => {
    expect(atPath({ ideas: { items: [1, 2] } }, 'ideas.items')).toEqual([1, 2]);
    expect(atPath({ items: [] }, 'nope.items')).toBeUndefined();
    expect(cell(null)).toBe('');
    expect(cell({ a: 1 })).toBe('{"a":1}');
    expect(cell(12)).toBe('12');
  });

  it('Space activity names who changed what', () => {
    expect(describeEntry({ seq: 2, op_id: 'x', actor: { kind: 'member', id: 'u' }, ops: [{ k: 'win.create' }], at: '' })).toBe('A member opened a window');
    expect(describeEntry({ seq: 3, op_id: 'y', actor: { kind: 'system', id: 'd' }, ops: [{ k: 'win.set' }, { k: 'win.set' }], at: '' })).toBe('FounderOS changed a window (2 changes)');
  });
});
