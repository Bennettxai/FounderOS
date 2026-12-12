// B-50 (spec/v3/workstreams/B-brain.md §6.9): the creature layer's API for A,
// in its logic (happy-dom has no WebGL2, so this proves the state, the
// counts, the queue, Calm's cut and the proxies; creature-layer.gl.spec.ts
// proves the drawing).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLIGHT_MAX, FLIGHT_STAGGER_MS, flightMs, flightPoint, getCreatureLayer, perchPoint, PERCH_GAP_PX, PERCH_PX, resetCreatureLayerForTests } from './layer';

const agent = (id: string, name = id) => ({ id, name, creature: { hue_family: 'dept-3' as const, seed: 7, swatch: null } });
const rect = (x: number, y: number, w = 40, h = 40) => ({ x, y, width: w, height: h });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
});
afterEach(() => {
  resetCreatureLayerForTests();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('flight geometry', () => {
  it('lasts 650 to 900 ms by distance', () => {
    expect(flightMs(0)).toBe(650);
    expect(flightMs(600)).toBe(775);
    expect(flightMs(5000)).toBe(900);
  });
  it('arcs with its apex 18% of the chord above it, and lands on its ends', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 1000, y: 0 };
    expect(flightPoint(a, b, 0)).toEqual(a);
    expect(flightPoint(a, b, 1)).toEqual(b);
    const mid = flightPoint(a, b, 0.5);
    expect(mid.x).toBeCloseTo(500, 6);
    expect(mid.y).toBeCloseTo(-180, 6);
  });
  it('perches 24 px on the top-right edge, lining up leftward 4 px apart', () => {
    const w = rect(100, 200, 400, 300);
    const p0 = perchPoint(w, 0);
    const p1 = perchPoint(w, 1);
    expect(p0.x).toBeLessThan(500);
    expect(p0.x - p1.x).toBe(PERCH_PX + PERCH_GAP_PX);
    expect(p0.y).toBeLessThan(200);
  });
});

describe('the layer API', () => {
  it('counts flights and perches through stats() and the test hook', async () => {
    const layer = getCreatureLayer();
    const done = layer.fly('a', rect(0, 0), rect(600, 0), { agent: agent('a') });
    await vi.advanceTimersByTimeAsync(16);
    expect(layer.stats().flights).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(done).resolves.toEqual({ agentId: 'a', cut: false, cancelled: false });
    expect(layer.stats().flights).toBe(0);
    const win = document.createElement('div');
    win.setAttribute('data-window-id', 'w1');
    document.body.appendChild(win);
    layer.perch('a', 'w1');
    expect(layer.stats().perches).toBe(1);
    layer.release('a');
    expect(layer.stats().perches).toBe(0);
  });

  it('flies at most 3 at once; the rest wait and start 120 ms apart', async () => {
    const layer = getCreatureLayer();
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const all = ids.map((id) => layer.fly(id, rect(0, 0), rect(10, 0), { agent: agent(id) }));
    await vi.advanceTimersByTimeAsync(1);
    // The first starts at once; the next two follow at the stagger.
    expect(layer.stats().flights).toBe(1);
    await vi.advanceTimersByTimeAsync(FLIGHT_STAGGER_MS * 2 + 2);
    expect(layer.stats().flights).toBe(FLIGHT_MAX);
    expect(layer.stats().queued).toBe(2);
    await vi.advanceTimersByTimeAsync(3000);
    const res = await Promise.all(all);
    expect(res.every((r) => !r.cut && !r.cancelled)).toBe(true);
    expect(layer.stats()).toMatchObject({ flights: 0, queued: 0 });
  });

  it('under Calm a flight is an instant cut', async () => {
    const layer = getCreatureLayer();
    layer.setCalm(true);
    const r = await layer.fly('a', rect(0, 0), rect(800, 400), { agent: agent('a') });
    expect(r).toEqual({ agentId: 'a', cut: true, cancelled: false });
    expect(layer.stats().flights).toBe(0);
  });

  it('turning Calm on mid-flight lands it at once', async () => {
    const layer = getCreatureLayer();
    const p = layer.fly('a', rect(0, 0), rect(800, 0), { agent: agent('a') });
    await vi.advanceTimersByTimeAsync(50);
    layer.setCalm(true);
    await expect(p).resolves.toMatchObject({ cut: true });
  });

  it('an aborted flight resolves cancelled and frees its slot', async () => {
    const layer = getCreatureLayer();
    const ac = new AbortController();
    const p = layer.fly('a', rect(0, 0), rect(800, 0), { agent: agent('a'), signal: ac.signal });
    await vi.advanceTimersByTimeAsync(20);
    ac.abort();
    await expect(p).resolves.toMatchObject({ cancelled: true });
    expect(layer.stats().flights).toBe(0);
  });

  it('never flies on its own: no fly call, no flight', async () => {
    const layer = getCreatureLayer();
    const host = document.createElement('span');
    document.body.appendChild(host);
    layer.mount(host, agent('a'), 32);
    layer.setState('a', 'working');
    await vi.advanceTimersByTimeAsync(2000);
    expect(layer.stats()).toMatchObject({ flights: 0, perches: 0, mounts: 1 });
  });

  it('gives each mount a proxy button with the name, the state and data-agent-avatar', () => {
    const layer = getCreatureLayer();
    const host = document.createElement('span');
    document.body.appendChild(host);
    const h = layer.mount(host, agent('a', 'Ledger'), 32, { state: 'working' });
    const b = host.querySelector('button')!;
    expect(b.getAttribute('aria-label')).toBe('Ledger, working');
    expect(b.getAttribute('data-agent-avatar')).toBe('dept-3');
    layer.setState('a', 'disabled', 'needs_setup');
    expect(b.getAttribute('aria-label')).toBe('Ledger, needs setup');
    // A reason only goes with disabled (K7).
    layer.setState('a', 'idle', 'paused');
    expect(b.getAttribute('aria-label')).toBe('Ledger, idle');
    h.unmount();
    expect(host.querySelector('button')).toBeNull();
    expect(layer.stats().mounts).toBe(0);
  });

  it('perched and flying creatures get a positioned proxy; clicks report where', async () => {
    const layer = getCreatureLayer();
    const seen: string[] = [];
    layer.configure({ onActivate: (id, where) => seen.push(`${id}:${where}`), windowRect: () => rect(0, 100, 300, 200) });
    layer.perch('a', 'w1', { agent: agent('a', 'Ledger') });
    const proxy = document.querySelector<HTMLButtonElement>('[data-creature-proxies] button')!;
    expect(proxy.getAttribute('aria-label')).toBe('Ledger, idle');
    proxy.click();
    expect(seen).toEqual(['a:perch']);
    layer.release('a');
    expect(document.querySelector('[data-creature-proxies] button')).toBeNull();
  });

  it('without WebGL2 a mounted creature falls back to the static SVG', async () => {
    const layer = getCreatureLayer();
    const host = document.createElement('span');
    document.body.appendChild(host);
    layer.mount(host, agent('a'), 32, { state: 'needs_you' });
    await vi.advanceTimersByTimeAsync(20);
    expect(layer.stats().gl).toBe(false);
    const svg = host.querySelector('svg[data-creature-svg]');
    expect(svg?.getAttribute('data-state')).toBe('needs_you');
  });
});
