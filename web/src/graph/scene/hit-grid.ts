/**
 * Hit testing on the CPU (W06-06): a uniform grid of 32 px cells over the
 * nodes' target positions. Drift (at most 1.2 px) is ignored. A lookup reads
 * one cell, so a pointermove costs O(1) however many nodes there are; the GPU
 * is never read back.
 *
 * Positions are stage px relative to the stage centre (the scene model's
 * frame). Nodes that turn with the constellation are kept in their own grid
 * and looked up with the pointer turned back by the current rotation.
 */
export const CELL = 32;

export type HitInput = {
  n: number;
  x: Float32Array;
  y: Float32Array;
  /** Hit radius (scale included); 0 or less: not hittable. */
  r: Float32Array;
  /** Nodes [0, nRot) are in the rotating frame. */
  nRot: number;
};

class Grid {
  private cols = 0;
  private rows = 0;
  private x0 = 0;
  private y0 = 0;
  private start = new Uint32Array(1);
  private list = new Uint32Array(0);

  build(inp: HitInput, from: number, to: number): void {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = from; i < to; i++) {
      const r = inp.r[i];
      if (!(r > 0)) continue;
      minX = Math.min(minX, inp.x[i] - r);
      minY = Math.min(minY, inp.y[i] - r);
      maxX = Math.max(maxX, inp.x[i] + r);
      maxY = Math.max(maxY, inp.y[i] + r);
    }
    if (minX === Infinity) {
      this.cols = this.rows = 0;
      return;
    }
    this.x0 = Math.floor(minX / CELL) * CELL;
    this.y0 = Math.floor(minY / CELL) * CELL;
    this.cols = Math.floor((maxX - this.x0) / CELL) + 1;
    this.rows = Math.floor((maxY - this.y0) / CELL) + 1;
    const cells = this.cols * this.rows;
    const count = new Uint32Array(cells + 1);
    const each = (i: number, fn: (c: number) => void) => {
      const r = inp.r[i];
      const c0 = Math.floor((inp.x[i] - r - this.x0) / CELL);
      const c1 = Math.floor((inp.x[i] + r - this.x0) / CELL);
      const r0 = Math.floor((inp.y[i] - r - this.y0) / CELL);
      const r1 = Math.floor((inp.y[i] + r - this.y0) / CELL);
      for (let yy = r0; yy <= r1; yy++) for (let xx = c0; xx <= c1; xx++) fn(yy * this.cols + xx);
    };
    for (let i = from; i < to; i++) if (inp.r[i] > 0) each(i, (c) => count[c + 1]++);
    for (let c = 0; c < cells; c++) count[c + 1] += count[c];
    this.start = count;
    this.list = new Uint32Array(count[cells]);
    const fill = count.slice(0, cells);
    for (let i = from; i < to; i++) if (inp.r[i] > 0) each(i, (c) => (this.list[fill[c]++] = i));
  }

  /** The nearest node whose circle holds (px, py), or -1. */
  find(inp: HitInput, px: number, py: number): number {
    if (!this.cols) return -1;
    const cx = Math.floor((px - this.x0) / CELL);
    const cy = Math.floor((py - this.y0) / CELL);
    if (cx < 0 || cy < 0 || cx >= this.cols || cy >= this.rows) return -1;
    const c = cy * this.cols + cx;
    let best = -1;
    let bestD = Infinity;
    for (let k = this.start[c]; k < this.start[c + 1]; k++) {
      const i = this.list[k];
      const dx = px - inp.x[i];
      const dy = py - inp.y[i];
      const d2 = dx * dx + dy * dy;
      const r = inp.r[i];
      // Inside the circle; the closest centre (relative to its radius) wins.
      if (d2 <= r * r && d2 / (r * r) < bestD) {
        bestD = d2 / (r * r);
        best = i;
      }
    }
    return best;
  }
}

export class HitGrid {
  private still = new Grid();
  private turning = new Grid();
  private inp: HitInput | null = null;

  build(inp: HitInput): void {
    this.inp = inp;
    this.turning.build(inp, 0, inp.nRot);
    this.still.build(inp, inp.nRot, inp.n);
  }

  /** The node under (px, py) (centre-relative stage px), with the constellation turned by `rot`. */
  find(px: number, py: number, rot = 0): number {
    const inp = this.inp;
    if (!inp) return -1;
    const hit = this.still.find(inp, px, py);
    if (hit >= 0 && hit !== this.coreIndex) return hit;
    const c = Math.cos(-rot);
    const s = Math.sin(-rot);
    const turned = this.turning.find(inp, c * px - s * py, s * px + c * py);
    return turned >= 0 ? turned : hit;
  }

  /** A large container node (the core) loses to anything drawn over it. */
  coreIndex = -1;
}
