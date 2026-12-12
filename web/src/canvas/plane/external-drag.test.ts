import { afterEach, describe, expect, it } from 'vitest';
import { setActiveEngine } from '../active';
import { CanvasEngine } from '../engine';
import { beginExternalDrag } from '../index';
import { MemoryTransport } from '../sync/memory';
import { KINDS } from '../testing/kinds';

/**
 * C §3.9 beginExternalDrag (coordinator, 2026-12-11): the ghost under the
 * pointer is the window that will open, at `spec.size` clamped to the
 * kind's limits (P's manifest pages pass one), not the kind's default; and
 * the drop opens it at that size with its top left at the drop point.
 */
function mount() {
  const transport = new MemoryTransport({ kinds: KINDS });
  const engine = new CanvasEngine({ spaceId: 's', transport, kinds: KINDS });
  const stage = document.createElement('div');
  const overlay = document.createElement('div');
  overlay.dataset.canvasOverlay = '';
  stage.append(overlay);
  document.body.append(stage);
  engine.attachDom({ stage, world: document.createElement('div'), liveRegion: null });
  engine.camera.setViewport(1440, 900);
  engine.camera.set({ zoom: 0.5 });
  setActiveEngine(engine);
  return { engine, stage };
}

afterEach(() => {
  setActiveEngine(null);
  document.body.innerHTML = '';
});

const pointer = (type: string) => new MouseEvent(type, { clientX: 0, clientY: 0, bubbles: true });

describe('external drag', () => {
  it('the ghost takes spec.size at the camera zoom, and the drop opens that size', async () => {
    const { engine, stage } = mount();
    const d = beginExternalDrag({ spec: { kind: 'module', ref: { type: 'module_page', id: 'lab:ideas' }, props: { path: '/lab' }, title: 'Ideas', size: { w: 900, h: 640 } } }, pointer('pointerdown') as PointerEvent);
    const ghost = stage.querySelector<HTMLElement>('[data-canvas-ghost]')!;
    expect(ghost.hidden).toBe(false);
    expect([ghost.style.width, ghost.style.height]).toEqual(['450px', '320px']);
    document.dispatchEvent(pointer('pointerup'));
    const w = await d.done;
    expect(w?.rect).toMatchObject({ w: 900, h: 640 });
    expect(engine.getWindow(w!.id)!.rect).toMatchObject({ w: 900, h: 640 });
  });

  it('the size is clamped to the kind, and without one the ghost is the default', async () => {
    const { stage } = mount();
    // module: min 480 x 360, default 1100 x 760.
    const a = beginExternalDrag({ spec: { kind: 'module', ref: null, title: 'Tiny', size: { w: 10, h: 10 } } }, pointer('pointerdown') as PointerEvent);
    const g = stage.querySelector<HTMLElement>('[data-canvas-ghost]')!;
    expect([g.style.width, g.style.height]).toEqual(['240px', '180px']);
    a.cancel();
    expect(await a.done).toBeNull();
    beginExternalDrag({ spec: { kind: 'module', ref: null, title: 'Plain' } }, pointer('pointerdown') as PointerEvent);
    const g2 = stage.querySelector<HTMLElement>('[data-canvas-ghost]')!;
    expect([g2.style.width, g2.style.height]).toEqual(['550px', '380px']);
  });
});
