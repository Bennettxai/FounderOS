import { describe, expect, it } from 'vitest';
import { CanvasEngine } from './engine';
import { HISTORY_CAP, History } from './history';
import { applyBatch, emptyState } from './model';
import { MemoryTransport } from './sync/memory';
import { KINDS } from './testing/kinds';
import type { CanvasWindow, Op } from './types';

/**
 * C-24 (C §3.5): undo and redo. A per-user stack of inverse op batches, at
 * most 100 entries, covering create, move, resize, z, state, group, lock,
 * title and props. An entry whose window someone else deleted is skipped.
 */
const flush = () => new Promise((r) => setTimeout(r, 0));

function mount() {
  const transport = new MemoryTransport({ kinds: KINDS });
  const engine = new CanvasEngine({ spaceId: 's', transport, kinds: KINDS });
  engine.camera.setViewport(1440, 900);
  return { engine, transport };
}

/** The live space as a plain value, without the server's bookkeeping (an undone create sits in the Trash). */
function picture(engine: CanvasEngine) {
  const ws = engine
    .windows()
    .map((w) => ({ id: w.id, rect: w.rect, z: w.z, state: w.state, group_id: w.group_id, title: w.title, locked: w.locked, props: w.props }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const gs = engine
    .groups()
    .map((g) => ({ id: g.id, name: g.name, z: g.z }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return structuredClone({ ws, gs });
}

describe('undo and redo', () => {
  it('every op kind has an inverse: each action undone restores the space exactly, and redo puts it back', async () => {
    const { engine, transport } = mount();
    const a = await engine.openWindow({ kind: 'notes', ref: null, title: 'A' }, { x: 0, y: 0 });
    const b = await engine.openWindow({ kind: 'notes', ref: null, title: 'B' }, { x: 600, y: 0 });
    const actions: [string, () => Promise<unknown> | unknown][] = [
      ['create', () => engine.openWindow({ kind: 'table', ref: { type: 'table_view', id: 't' }, title: 'T' }, { x: 0, y: 700 })],
      ['move', () => engine.setRects(new Map([[a.id, { ...engine.getWindow(a.id)!.rect, x: 40, y: 80 }]]), 'Move')],
      ['resize', () => engine.setRects(new Map([[b.id, { ...engine.getWindow(b.id)!.rect, w: 520, h: 610 }]]), 'Resize')],
      ['move with z (a drag brings its window to front in the same batch)', () => engine.setRects(new Map([[a.id, { ...engine.getWindow(a.id)!.rect, x: 90 }]]), 'Move', engine.frontOps([a.id]))],
      ['state: minimize', () => engine.setWindowState([a.id], 'minimized', 'Minimize')],
      ['state: close', () => engine.setWindowState([b.id], 'docked', 'Close')],
      ['state: restore', () => engine.setWindowState([b.id], 'normal', 'Restore')],
      ['state: restore a minimized window', () => engine.setWindowState([a.id], 'normal', 'Restore')],
      ['group', () => engine.groupWindows([a.id, b.id], 'Pair')],
      ['ungroup', () => engine.ungroup([engine.getWindow(a.id)!.group_id!])],
      ['lock', () => engine.setLocked([a.id], true)],
      ['unlock', () => engine.setLocked([a.id], false)],
      ['title', () => engine.rename(b.id, 'Renamed')],
      ['props', () => engine.setProps(b.id, { content_zoom: 1.5 }, 'Content zoom')],
      ['delete', () => engine.deleteWindows([b.id])],
      ['restore', () => engine.restoreWindow(b.id)],
    ];
    for (const [name, act] of actions) {
      const before = picture(engine);
      await act();
      await flush();
      const after = picture(engine);
      expect(after, `${name} changed something`).not.toEqual(before);
      engine.undo();
      await flush();
      expect(picture(engine), `undo ${name}`).toEqual(before);
      engine.redo();
      await flush();
      expect(picture(engine), `redo ${name}`).toEqual(after);
    }
    // The server holds what the client holds.
    for (const w of engine.windows()) expect(transport.windows.get(w.id)!.rect).toEqual(w.rect);
    engine.dispose();
  });

  it('redo of an undone create is a restore, never a second create', async () => {
    const { engine, transport } = mount();
    const w = await engine.openWindow({ kind: 'notes', ref: null, title: 'N' }, { x: 0, y: 0 });
    engine.undo();
    await flush();
    expect(engine.getWindow(w.id)!.deleted_at).toBeTruthy();
    engine.redo();
    await flush();
    expect(engine.getWindow(w.id)!.deleted_at).toBeNull();
    expect(transport.count((op) => op.k === 'win.create')).toBe(1);
    expect(transport.count((op) => op.k === 'win.restore')).toBe(1);
    engine.dispose();
  });

  it('a new action clears redo; camera moves are never undoable', async () => {
    const { engine } = mount();
    const w = await engine.openWindow({ kind: 'notes', ref: null, title: 'N' }, { x: 0, y: 0 });
    await engine.rename(w.id, 'One');
    engine.undo();
    await flush();
    expect(engine.history.canRedo()).toBe(true);
    await engine.rename(w.id, 'Two');
    expect(engine.history.canRedo()).toBe(false);
    const sizes = engine.history.sizes;
    engine.camera.panBy(300, 300);
    engine.camera.set({ zoom: 0.5 });
    expect(engine.history.sizes).toEqual(sizes);
    engine.dispose();
  });

  it('holds at most 100 entries, dropping the oldest', async () => {
    const { engine } = mount();
    const w = await engine.openWindow({ kind: 'notes', ref: null, title: 't0' }, { x: 0, y: 0 });
    for (let i = 1; i <= 150; i++) await engine.rename(w.id, `t${i}`);
    expect(HISTORY_CAP).toBe(100);
    expect(engine.history.sizes.undo).toBe(100);
    for (let i = 0; i < 120; i++) engine.undo();
    await flush();
    // 100 renames undone: back to t50, never past it.
    expect(engine.getWindow(w.id)!.title).toBe('t50');
    expect(engine.history.sizes.redo).toBe(100);
    engine.dispose();
  });

  it("skips an entry whose window someone else deleted, and undoes the one before it", async () => {
    const { engine, transport } = mount();
    const a = await engine.openWindow({ kind: 'notes', ref: null, title: 'A' }, { x: 0, y: 0 });
    const b = await engine.openWindow({ kind: 'notes', ref: null, title: 'B' }, { x: 600, y: 0 });
    await engine.rename(a.id, 'A2');
    await engine.rename(b.id, 'B2');
    await flush();
    transport.remote([{ k: 'win.delete', id: b.id }]);
    await flush();
    expect(engine.getWindow(b.id)!.deleted_at).toBeTruthy();
    engine.undo();
    await flush();
    // The rename of B was skipped (B is gone); A's rename was undone instead.
    expect(engine.getWindow(a.id)!.title).toBe('A');
    expect(engine.getWindow(b.id)!.deleted_at).toBeTruthy();
    engine.dispose();
  });

  it('a rejected batch leaves no undo entry', async () => {
    const { engine, transport } = mount();
    const w = await engine.openWindow({ kind: 'notes', ref: null, title: 'N' }, { x: 0, y: 0 });
    const n = engine.history.sizes.undo;
    transport.rejectNext = { code: 'invalid', message: 'no' };
    await engine.rename(w.id, 'Nope');
    expect(engine.getWindow(w.id)!.title).toBe('N');
    expect(engine.history.sizes.undo).toBe(n);
    engine.dispose();
  });

  it('the model: a batch then its inverse is the identity, for every op kind', () => {
    const s = emptyState();
    const w = { id: 'w', space_id: 's', kind: 'notes', ref: null, rect: { x: 0, y: 0, w: 400, h: 480 }, z: 'V', state: 'normal', group_id: null, title: 'W', locked: false, props: {}, version: 1, deleted_at: null } as CanvasWindow;
    applyBatch(s, [{ k: 'win.create', window: w }]);
    const g = { id: 'g', space_id: 's', name: 'G', z: 'U', version: 1 };
    const batches: Op[][] = [
      [{ k: 'win.set', id: 'w', p: { rect: { x: 5, y: 6, w: 500, h: 500 }, z: 'X', state: 'minimized', title: 'T', locked: true, props: { content_zoom: 2 } } }],
      [{ k: 'group.create', group: g }, { k: 'win.set', id: 'w', p: { group_id: 'g' } }],
      [{ k: 'win.delete', id: 'w' }],
    ];
    for (const ops of batches) {
      const before = structuredClone({ w: [...s.windows.values()], g: [...s.groups.values()] });
      const inv = applyBatch(s, ops);
      applyBatch(s, inv);
      const after = { w: [...s.windows.values()], g: [...s.groups.values()] };
      expect(after).toEqual(before);
    }
    // group.delete takes the members out, and its inverse puts them back.
    applyBatch(s, [{ k: 'group.create', group: g }, { k: 'win.set', id: 'w', p: { group_id: 'g' } }]);
    const inv = applyBatch(s, [{ k: 'group.delete', id: 'g' }]);
    expect(s.windows.get('w')!.group_id).toBeNull();
    applyBatch(s, inv);
    expect(s.windows.get('w')!.group_id).toBe('g');
    expect(s.groups.get('g')).toBeTruthy();
  });

  it('History on its own: undo moves an entry to redo with its inverse', () => {
    const h = new History();
    h.record([{ k: 'win.delete', id: 'x' }], 'Open');
    const seen: Op[][] = [];
    h.undo(
      () => false,
      (ops) => {
        seen.push(ops);
        return [{ k: 'win.restore', id: 'x' }];
      },
    );
    expect(seen).toEqual([[{ k: 'win.delete', id: 'x' }]]);
    expect(h.sizes).toEqual({ undo: 0, redo: 1 });
  });
});
