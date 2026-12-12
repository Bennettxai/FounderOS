/// <reference lib="webworker" />
/**
 * The atlas bake's GPU half (B-47): one OffscreenCanvas WebGL2 context in a
 * worker, the creature program from gl.ts, one draw per pass, then an
 * ImageBitmap (and a PNG blob for CSS sprites). No colour is named here: the
 * main thread sends the inks it resolved from tokens.
 */
import { CreatureRenderer } from './gl';
import type { BakeRequest, BakeResponse } from './bake';

let renderer: CreatureRenderer | null = null;
let canvas: OffscreenCanvas | null = null;

self.onmessage = async (ev: MessageEvent<BakeRequest>) => {
  const req = ev.data;
  const t0 = performance.now();
  try {
    if (typeof OffscreenCanvas === 'undefined') throw new Error('no OffscreenCanvas');
    if (!canvas || !renderer) {
      canvas = new OffscreenCanvas(req.width, req.height);
      renderer = new CreatureRenderer(canvas, req.inks, { preserve: true });
    }
    renderer.inks = req.inks;
    renderer.resize(req.width, req.height, 1);
    renderer.clear();
    for (const p of req.passes) renderer.draw({ data: p.data, time: p.time, calm: p.calm });
    renderer.gl.finish();
    const bitmap = canvas.transferToImageBitmap();
    const ms = performance.now() - t0;
    let blob: Blob | null = null;
    if (req.blob) {
      // transferToImageBitmap left the canvas blank: copy the bitmap to a 2D canvas to encode it.
      const c2 = new OffscreenCanvas(bitmap.width, bitmap.height);
      c2.getContext('2d')!.drawImage(bitmap, 0, 0);
      blob = await c2.convertToBlob({ type: 'image/png' });
    }
    const res: BakeResponse = { id: req.id, bitmap, blob, ms };
    (self as unknown as Worker).postMessage(res, [bitmap]);
  } catch (e) {
    const res: BakeResponse = { id: req.id, bitmap: null, blob: null, ms: performance.now() - t0, error: e instanceof Error ? e.message : String(e) };
    (self as unknown as Worker).postMessage(res);
  }
};
