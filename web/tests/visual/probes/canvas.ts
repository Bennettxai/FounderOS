/** The resize probe's blank-canvas check (W03-18; W06-04 relies on it for /brain). */
import type { Rect } from './agent';
import type { Frame } from './pixels';

/** The canvases that went blank for one frame: >= 98 % one colour while the frames before and after aren't. */
export function blankCanvasFrames(frames: Frame[], canvases: (t: number) => Rect[]): number {
  const uniform = (f: Frame, r: Rect) => {
    const s = f.width / (f.deviceWidth || f.width);
    const x0 = Math.max(0, Math.floor(r.x * s));
    const y0 = Math.max(0, Math.floor(r.y * s));
    const x1 = Math.min(f.width, Math.ceil((r.x + r.width) * s));
    const y1 = Math.min(f.height, Math.ceil((r.y + r.height) * s));
    if (x1 - x0 < 4 || y1 - y0 < 4) return false;
    const hist = new Map<number, number>();
    let n = 0;
    for (let y = y0; y < y1; y += 2)
      for (let x = x0; x < x1; x += 2) {
        const l = f.lum[y * f.width + x]! >> 2;
        hist.set(l, (hist.get(l) ?? 0) + 1);
        n++;
      }
    return Math.max(...hist.values()) / n >= 0.98;
  };
  // a run of uniform frames with a non-uniform frame on each side: the canvas went blank, then came back
  let blanks = 0;
  const regions = (k: number) => canvases(frames[k]!.t);
  for (let k = 1; k < frames.length - 1; k++) {
    for (const r of regions(k)) {
      if (!uniform(frames[k]!, r) || uniform(frames[k - 1]!, r)) continue;
      let e = k;
      while (e + 1 < frames.length && uniform(frames[e + 1]!, r)) e++;
      if (e + 1 < frames.length) blanks++;
    }
  }
  return blanks;
}
