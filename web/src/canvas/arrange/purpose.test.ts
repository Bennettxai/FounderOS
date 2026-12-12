import { describe, expect, it } from 'vitest';
import { KINDS } from '../testing/kinds';
import type { Purpose, WindowKind } from '../types';
import { GAP, PURPOSE_ORDER, SHELF_TRIES, type ArrangeWindow, arrangeAll, purposeOf } from './arrange';
import { union } from './geometry';

/**
 * C-17 (C §3.4): arrange all groups windows by purpose, left to right:
 * talk, build, make, see. Each group is shelf-packed in its current reading
 * order (y, then x); eight shelf widths are tried and the one closest to
 * the target's aspect wins.
 */
const SPEC: Record<Purpose, WindowKind[]> = {
  talk: ['agent_chat', 'conductor', 'whatsapp'],
  build: ['terminal_local', 'terminal_cloud', 'browser_embed', 'browser_local', 'browser_cloud', 'computer'],
  make: ['video', 'canvas_board', 'notes'],
  see: ['table', 'module', 'widget', 'brain', 'agents', 'user_module'],
};

const win = (id: string, kind: WindowKind, x: number, y: number, w = 400, h = 300): ArrangeWindow => {
  const k = KINDS.find((s) => s.kind === kind)!;
  return { id, kind, rect: { x, y, w, h }, z: 'V', min: k.min, max: k.max, purpose: k.purpose };
};

describe('arrange by purpose', () => {
  it('K2 gives every kind the purpose C §3.4 names, and the fallback agrees', () => {
    for (const [p, kinds] of Object.entries(SPEC))
      for (const k of kinds) {
        expect(KINDS.find((s) => s.kind === k)?.purpose, k).toBe(p);
        expect(purposeOf({ kind: k }), k).toBe(p);
      }
    expect(PURPOSE_ORDER).toEqual(['talk', 'build', 'make', 'see']);
    expect(SHELF_TRIES).toBe(8);
  });

  it('groups sit left to right: talk, build, make, see', () => {
    const ws = [
      win('s1', 'table', -900, 0),
      win('m1', 'notes', 0, 0),
      win('b1', 'browser_embed', 900, 0),
      win('t1', 'agent_chat', 1800, 0),
      win('s2', 'widget', 0, 900),
      win('b2', 'computer', 900, 900, 480, 270),
      win('t2', 'conductor', -900, 900),
      win('m2', 'video', 1800, 900),
    ];
    const out = arrangeAll(ws, { x: 0, y: 0, w: 1392, h: 756 });
    const box = (p: Purpose) => union(ws.filter((w) => purposeOf(w) === p).map((w) => out.get(w.id)!))!;
    for (let i = 0; i + 1 < PURPOSE_ORDER.length; i++) {
      const a = box(PURPOSE_ORDER[i]!);
      const b = box(PURPOSE_ORDER[i + 1]!);
      expect(a.x + a.w + GAP, `${PURPOSE_ORDER[i]} before ${PURPOSE_ORDER[i + 1]}`).toBeLessThanOrEqual(b.x);
    }
  });

  it('inside a group, reading order (y, then x) is kept', () => {
    // Four notes: reading order is c (y 0, x -50), a (y 0, x 400), d (y 10), b (y 500).
    const ws = [win('a', 'notes', 400, 0), win('b', 'notes', -800, 500), win('c', 'notes', -50, 0), win('d', 'notes', -900, 10)];
    const out = arrangeAll(ws, { x: 0, y: 0, w: 1800, h: 400 });
    const order = [...ws].sort((p, q) => out.get(p.id)!.y - out.get(q.id)!.y || out.get(p.id)!.x - out.get(q.id)!.x).map((w) => w.id);
    expect(order).toEqual(['c', 'a', 'd', 'b']);
  });

  it('the shelf width follows the target aspect: wide targets give one row, tall ones a column', () => {
    const ws = Array.from({ length: 6 }, (_, i) => win(`n${i}`, 'notes', i * 10, 0, 400, 400));
    const wide = arrangeAll(ws, { x: 0, y: 0, w: 6000, h: 400 });
    expect(new Set([...wide.values()].map((r) => r.y)).size).toBe(1);
    const tall = arrangeAll(ws, { x: 0, y: 0, w: 400, h: 6000 });
    expect(new Set([...tall.values()].map((r) => r.x)).size).toBe(1);
  });
});
