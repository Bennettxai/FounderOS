import { afterEach, describe, expect, it } from 'vitest';
import { setActiveEngine } from './active';
import { CanvasEngine } from './engine';
import { beginExternalDrag, findWindow, focusWindow, getCameraStore, getWindowScreenRect, onDrag, openWindow, registerRenderer, registerWindowMenuItem, setWindowProps } from './index';
import { rendererFor, windowMenuItems } from './kinds/registry';
import { MemoryTransport } from './sync/memory';
import { KINDS } from './testing/kinds';
import { CanvasError, MAX_WINDOWS, SPACE_FULL_MESSAGE } from './types';

/**
 * The public client API (C §3.9) the other workstreams call: its surface
 * works against a mounted engine and refuses honestly without one.
 */
const SPACE = '01900000-0000-7000-8000-000000000001';

function mount() {
  const transport = new MemoryTransport({ kinds: KINDS });
  const engine = new CanvasEngine({ spaceId: SPACE, transport, kinds: KINDS });
  engine.camera.setViewport(1440, 900);
  setActiveEngine(engine);
  return { engine, transport };
}

afterEach(() => setActiveEngine(null));

describe('canvas public API', () => {
  it('refuses without a mounted space', async () => {
    await expect(openWindow({ kind: 'notes', ref: null, title: 'N' })).rejects.toBeInstanceOf(CanvasError);
    expect(findWindow({ type: 'thread', id: 'x' })).toBeNull();
    expect(focusWindow('nope')).toBe(false);
    expect(getWindowScreenRect('nope')).toBeNull();
    expect(getCameraStore()).toBeNull();
    const d = beginExternalDrag({ spec: { kind: 'notes', ref: null, title: 'N' } }, new MouseEvent('pointerdown'));
    await expect(d.done).resolves.toBeNull();
  });

  it('openWindow places, commits one op and finds the window by ref', async () => {
    const { engine, transport } = mount();
    const w = await openWindow({ kind: 'agent_chat', ref: { type: 'thread', id: 't1' }, title: 'Chat' });
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]!.ops[0]!.k).toBe('win.create');
    expect(w.rect.w).toBe(440);
    expect(w.rect.h).toBe(600);
    expect(findWindow({ type: 'thread', id: 't1' })?.id).toBe(w.id);
    expect(findWindow({ type: 'thread', id: 't1' }, (x) => x.kind === 'notes')).toBeNull();
    expect(engine.getUi().focusedId).toBe(w.id);
    // At a world point: its top left lands there.
    const at = await openWindow({ kind: 'notes', ref: null, title: 'Notes' }, { x: 100, y: 200 });
    expect(at.rect).toMatchObject({ x: 100, y: 200, w: 400, h: 480 });
    expect(getCameraStore()).toBe(engine.camera);
  });

  it('a reserved kind is refused; a full space says so', async () => {
    const { engine } = mount();
    await expect(openWindow({ kind: 'whatsapp', ref: null, title: 'W' })).rejects.toMatchObject({ code: 'invalid' });
    for (let i = 0; i < MAX_WINDOWS; i++) await engine.openWindow({ kind: 'notes', ref: null, title: `n${i}` }, { x: i * 10, y: 0 });
    await expect(openWindow({ kind: 'notes', ref: null, title: 'one too many' })).rejects.toMatchObject({ code: 'conflict', reason: 'space_full', message: SPACE_FULL_MESSAGE });
  });

  it('focusWindow reopens a closed window and brings it to front', async () => {
    const { engine } = mount();
    const a = await openWindow({ kind: 'notes', ref: null, title: 'A' }, { x: 0, y: 0 });
    const b = await openWindow({ kind: 'notes', ref: null, title: 'B' }, { x: 500, y: 0 });
    await engine.setWindowState([a.id], 'docked', 'Close');
    expect(engine.getWindow(a.id)!.state).toBe('docked');
    expect(focusWindow(a.id)).toBe(true);
    expect(engine.getWindow(a.id)!.state).toBe('normal');
    expect(engine.getWindow(a.id)!.z > engine.getWindow(b.id)!.z).toBe(true);
    expect(engine.getUi().focusedId).toBe(a.id);
  });

  it('registries: renderers and menu items register and unregister', () => {
    const Live = () => null;
    const off = registerRenderer({ kind: 'notes', Live, Snapshot: () => null });
    expect(rendererFor('notes')?.Live).toBe(Live);
    off();
    expect(rendererFor('notes')).toBeUndefined();
    const offItem = registerWindowMenuItem({ id: 'share', label: 'Share this window', when: (w) => w.kind === 'notes', onSelect: () => {} });
    expect(windowMenuItems({ kind: 'notes' } as never).map((i) => i.id)).toEqual(['share']);
    expect(windowMenuItems({ kind: 'table' } as never)).toEqual([]);
    offItem();
  });

  it('onDrag follows the space on screen', () => {
    const seen: string[] = [];
    const off = onDrag((e) => seen.push(e.phase));
    const { engine } = mount();
    engine.emitDrag({ phase: 'start', mode: 'move', rects: new Map(), pointer: { x: 0, y: 0 } });
    off();
    engine.emitDrag({ phase: 'end', mode: 'move', rects: new Map(), pointer: { x: 0, y: 0 } });
    expect(seen).toEqual(['start']);
  });

  it('getWindowScreenRect maps world to client px', async () => {
    const { engine } = mount();
    engine.camera.set({ x: 10, y: 20, zoom: 0.5 });
    const w = await openWindow({ kind: 'notes', ref: null, title: 'A' }, { x: 100, y: 100 });
    expect(getWindowScreenRect(w.id)).toEqual({ x: 60, y: 70, w: 200, h: 240 });
  });

  it('openWindow honours spec.size, clamped to the kind min and max', async () => {
    mount();
    const a = await openWindow({ kind: 'notes', ref: null, title: 'A', size: { w: 640, h: 700 } }, { x: 0, y: 0 });
    expect(a.rect).toMatchObject({ w: 640, h: 700 });
    // notes: min 240 x 200, max 1200 x 2000.
    const small = await openWindow({ kind: 'notes', ref: null, title: 'B', size: { w: 10, h: 10 } }, { x: 0, y: 900 });
    expect(small.rect).toMatchObject({ w: 240, h: 200 });
    const big = await openWindow({ kind: 'notes', ref: null, title: 'C', size: { w: 99_999, h: 99_999 } }, { x: 2000, y: 0 });
    expect(big.rect).toMatchObject({ w: 1200, h: 2000 });
    // Without a point, the free slot takes the asked size too.
    const free = await openWindow({ kind: 'table', ref: null, title: 'D', size: { w: 500.4, h: 300.6 } });
    expect([free.rect.w, free.rect.h]).toEqual([500, 301]);
    await expect(openWindow({ kind: 'notes', ref: null, title: 'E', props: { blob: 'x'.repeat(9000) } })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('setWindowProps merges a patch through the op path: one win.set, undoable, refused honestly', async () => {
    await expect(setWindowProps('nope', { a: 1 })).rejects.toMatchObject({ code: 'unavailable' });
    const { engine, transport } = mount();
    const w = await openWindow({ kind: 'browser_embed', ref: null, title: 'Web', props: { url: 'https://example.com/' } }, { x: 0, y: 0 });
    const sent = transport.sent.length;
    const after = await setWindowProps(w.id, { url: 'https://example.org/', history: ['https://example.com/'] }, 'Navigate');
    expect(after.props).toEqual({ url: 'https://example.org/', history: ['https://example.com/'] });
    expect(transport.sent.length - sent).toBe(1);
    expect(transport.sent.at(-1)!.ops).toEqual([{ k: 'win.set', id: w.id, p: { props: after.props } }]);
    expect(transport.windows.get(w.id)!.props).toEqual(after.props);
    // A key set to undefined goes away.
    expect((await setWindowProps(w.id, { history: undefined })).props).toEqual({ url: 'https://example.org/' });
    engine.undo();
    await new Promise((r) => setTimeout(r, 0));
    expect(engine.getWindow(w.id)!.props).toEqual(after.props);
    await expect(setWindowProps('missing', { a: 1 })).rejects.toMatchObject({ code: 'not_found' });
    await expect(setWindowProps(w.id, { blob: 'x'.repeat(9000) })).rejects.toMatchObject({ code: 'invalid' });
    transport.rejectNext = { code: 'forbidden', message: 'no' };
    await expect(setWindowProps(w.id, { url: 'https://nope.example/' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(engine.getWindow(w.id)!.props).toEqual(after.props);
  });

  it('a screen layout places windows in stage px, holds the world, and is never an op', async () => {
    const { engine, transport } = mount();
    const world = document.createElement('div');
    const stage = document.createElement('div');
    engine.attachDom({ stage, world, liveRegion: null });
    const a = await openWindow({ kind: 'notes', ref: null, title: 'A' }, { x: 100, y: 100 });
    const el = document.createElement('section');
    engine.registerElement(a.id, el);
    engine.camera.set({ x: 50, y: 60, zoom: 0.5 });
    const sent = transport.sent.length;
    engine.setScreenLayout((w) => (w.id === a.id ? { x: 30, y: 40, scale: 0.25 } : null));
    expect(engine.hasScreenLayout()).toBe(true);
    expect(world.style.transform).toBe('translate3d(0px, 0px, 0) scale(1)');
    expect(el.style.transform).toBe('translate3d(30px, 40px, 0) scale(0.25)');
    expect(engine.screenRectOf(engine.getWindow(a.id)!)).toEqual({ x: 30, y: 40, w: 100, h: 120 });
    expect(engine.placementOf(a.id)).toEqual({ x: 30, y: 40, scale: 0.25 });
    engine.setScreenLayout(null);
    expect(world.style.transform).toBe('translate3d(50px, 60px, 0) scale(0.5)');
    expect(el.style.transform).toBe('translate3d(100px, 100px, 0)');
    expect(engine.camera.get()).toEqual({ x: 50, y: 60, zoom: 0.5 });
    expect(transport.sent.length).toBe(sent);
  });
});
