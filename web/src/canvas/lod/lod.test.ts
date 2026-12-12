import { describe, expect, it } from 'vitest';
import type { Level } from '../kinds/contract';
import type { CanvasWindow, LiveCost } from '../types';
import type { LiveBudgets } from './budgets';
import { HOT_KEEP, HOT_ZOOM, MIN_SCREEN_PX, PROMOTE_DELAY_MS, WARM_KEEP, WARM_ZOOM, type LodContext, assignLod, tally } from './controller';

/**
 * C-30 (C §3.7): the level of each window. The table, row by row: hot when
 * focused or on screen at zoom >= 0.6 inside its budget; warm at 0.3 to
 * 0.6 or over the hot budget; cold off screen, below 0.3, under 64 x 64
 * screen px, minimized or closed; frozen for an iframe past the mount cap.
 * Hysteresis (hot kept to 0.55, warm to 0.27), promotions only once the
 * camera has settled, demotions at once, and the priority inside a budget.
 */
const VIEW = { w: 1440, h: 900 };
const B: LiveBudgets = { iframe: 2, iframe_mounted: 3, webgl: 2, video: 1, stream: 1, native: 1 };

let n = 0;
function win(cost: LiveCost, x: number, y: number, extra: Partial<CanvasWindow> = {}): CanvasWindow & { cost: LiveCost } {
  n++;
  return { id: extra.id ?? `w${String(n).padStart(3, '0')}`, space_id: 's', kind: 'notes', ref: null, rect: { x, y, w: 400, h: 300 }, z: 'V', state: 'normal', group_id: null, title: '', locked: false, props: {}, version: 0, ...extra, cost } as CanvasWindow & { cost: LiveCost };
}
const costOf = (w: CanvasWindow) => (w as CanvasWindow & { cost: LiveCost }).cost;
const lod = (ws: CanvasWindow[], zoom = 1, ctx: Partial<LodContext> = {}, focused: string | null = null, cam = { x: 0, y: 0 }) => assignLod(ws, { ...cam, zoom }, VIEW, focused, B, { costOf, ...ctx });

describe('LOD table (C §3.7)', () => {
  it('the constants', () => {
    expect([HOT_ZOOM, HOT_KEEP, WARM_ZOOM, WARM_KEEP, MIN_SCREEN_PX, PROMOTE_DELAY_MS]).toEqual([0.6, 0.55, 0.3, 0.27, 64, 150]);
  });

  it('hot: on screen at zoom >= 0.6', () => {
    const a = win('none', 100, 100);
    expect(lod([a], 0.6).get(a.id)).toBe('hot');
    expect(lod([a], 2).get(a.id)).toBe('hot');
  });

  it('warm: on screen at zoom 0.3 to 0.6', () => {
    const a = win('none', 100, 100);
    expect(lod([a], 0.59).get(a.id)).toBe('warm');
    expect(lod([a], 0.3).get(a.id)).toBe('warm');
  });

  it('cold: zoom below 0.3', () => {
    const a = win('none', 100, 100);
    expect(lod([a], 0.29).get(a.id)).toBe('cold');
  });

  it('cold: off screen', () => {
    const a = win('none', 1500, 100);
    const b = win('none', -401, 100);
    const r = lod([a, b], 1);
    expect([r.get(a.id), r.get(b.id)]).toEqual(['cold', 'cold']);
    // A sliver on screen is on screen.
    const c = win('none', 1439, 100);
    expect(lod([c], 1).get(c.id)).toBe('hot');
  });

  it('cold: under 64 x 64 screen px', () => {
    const tiny = win('none', 0, 0, { rect: { x: 0, y: 0, w: 200, h: 200 } });
    // 200 x 0.31 = 62 px: cold even though the zoom says warm.
    expect(lod([tiny], 0.31).get(tiny.id)).toBe('cold');
    expect(lod([tiny], 0.33).get(tiny.id)).toBe('warm');
  });

  it('cold: minimized, closed or deleted, even when focused', () => {
    const m = win('iframe', 0, 0, { state: 'minimized' });
    const c = win('iframe', 0, 0, { state: 'docked' });
    const d = win('iframe', 0, 0, { deleted_at: 'x' });
    const r = lod([m, c, d], 1, {}, m.id);
    expect([r.get(m.id), r.get(c.id), r.get(d.id)]).toEqual(['cold', 'cold', 'cold']);
  });

  it('hot: the focused window, whatever the zoom or where it is', () => {
    const a = win('webgl', 5000, 5000);
    expect(lod([a], 0.1, {}, a.id).get(a.id)).toBe('hot');
  });

  it('warm: over the hot budget (webgl 2: the third terminal runs the DOM renderer)', () => {
    const ws = [win('webgl', 0, 0), win('webgl', 420, 0), win('webgl', 840, 0)];
    const r = lod(ws, 1);
    expect(tally(r, ws, costOf).webgl).toEqual({ hot: 2, warm: 1, cold: 0, frozen: 0 });
  });

  it('frozen: an iframe past the mount cap (hot 2, mounted 3)', () => {
    const ws = [win('iframe', 0, 0), win('iframe', 420, 0), win('iframe', 840, 0), win('iframe', 0, 320), win('iframe', 420, 320)];
    const r = lod(ws, 1);
    expect(tally(r, ws, costOf).iframe).toEqual({ hot: 2, warm: 1, cold: 0, frozen: 2 });
  });

  it('budgets per live_cost: video 1 playing, stream 1, native 1; none has no budget', () => {
    const ws = [win('video', 0, 0), win('video', 420, 0), win('stream', 840, 0), win('stream', 0, 320), win('native', 420, 320), win('native', 840, 320), ...Array.from({ length: 6 }, (_, i) => win('none', i * 200, 600, { rect: { x: i * 200, y: 600, w: 190, h: 200 } }))];
    const t = tally(lod(ws, 1), ws, costOf);
    expect(t.video).toEqual({ hot: 1, warm: 1, cold: 0, frozen: 0 });
    expect(t.stream).toEqual({ hot: 1, warm: 1, cold: 0, frozen: 0 });
    expect(t.native).toEqual({ hot: 1, warm: 1, cold: 0, frozen: 0 });
    expect(t.none!.hot).toBe(6);
  });

  it('hysteresis: hot is kept down to 0.55, warm down to 0.27', () => {
    const a = win('none', 100, 100);
    const prevHot = new Map<string, Level>([[a.id, 'hot']]);
    const prevWarm = new Map<string, Level>([[a.id, 'warm']]);
    expect(lod([a], 0.56, { prev: prevHot }).get(a.id)).toBe('hot');
    expect(lod([a], 0.54, { prev: prevHot }).get(a.id)).toBe('warm');
    // Coming up from warm, 0.56 is not enough.
    expect(lod([a], 0.56, { prev: prevWarm }).get(a.id)).toBe('warm');
    expect(lod([a], 0.28, { prev: prevWarm }).get(a.id)).toBe('warm');
    expect(lod([a], 0.26, { prev: prevWarm }).get(a.id)).toBe('cold');
    expect(lod([a], 0.28, { prev: new Map([[a.id, 'cold' as Level]]) }).get(a.id)).toBe('cold');
  });

  it('promotions wait for the camera to settle; demotions happen at once', () => {
    const a = win('iframe', 100, 100);
    const cold = new Map<string, Level>([[a.id, 'cold']]);
    expect(lod([a], 1, { prev: cold, promote: false }).get(a.id)).toBe('cold');
    expect(lod([a], 1, { prev: cold, promote: true }).get(a.id)).toBe('hot');
    const warm = new Map<string, Level>([[a.id, 'warm']]);
    expect(lod([a], 1, { prev: warm, promote: false }).get(a.id)).toBe('warm');
    const hot = new Map<string, Level>([[a.id, 'hot']]);
    expect(lod([a], 0.2, { prev: hot, promote: false }).get(a.id)).toBe('cold');
    expect(lod([a], 0.4, { prev: hot, promote: false }).get(a.id)).toBe('warm');
    // A frozen iframe stays frozen until the camera settles.
    const frozen = new Map<string, Level>([[a.id, 'frozen']]);
    expect(lod([a], 1, { prev: frozen, promote: false }).get(a.id)).toBe('frozen');
  });

  it('priority inside a budget: focused, then selected, then on-screen area, then most recently used, then id', () => {
    const big = win('webgl', 0, 0, { id: 'big', rect: { x: 0, y: 0, w: 900, h: 800 } });
    const sel = win('webgl', 1000, 0, { id: 'sel' });
    const foc = win('webgl', 1000, 400, { id: 'foc', rect: { x: 1000, y: 400, w: 100, h: 100 } });
    const recent = win('webgl', 1000, 600, { id: 'recent' });
    const z1 = win('webgl', 1100, 600, { id: 'z1' });
    const a1 = win('webgl', 1100, 600, { id: 'a1' });
    const all = [big, sel, foc, recent, z1, a1];
    const hot = (r: Map<string, Level>) => [...r].filter(([, l]) => l === 'hot').map(([id]) => id).sort();
    expect(hot(lod(all, 1, { selected: new Set(['sel']) }, 'foc'))).toEqual(['foc', 'sel']);
    expect(hot(lod(all, 1, {}, 'foc'))).toEqual(['big', 'foc']);
    // Equal areas: the most recently used, then the lower id.
    const same = [recent, z1, a1];
    expect(hot(lod(same, 1, { mru: new Map([['z1', 5], ['recent', 2]]) }))).toEqual(['recent', 'z1']);
    expect(hot(lod([z1, a1, win('webgl', 1100, 600, { id: 'm1' })], 1))).toEqual(['a1', 'm1']);
  });
});
