/**
 * The dot grid in screen space (W08-03, GladOS's `.bh-canvas::before`): a
 * 24-unit grid whose on-screen pitch doubles while it is under 18 px (and
 * halves while it is 36 px or more), so dots never crowd or thin out. The
 * pitch and offset follow the camera through CSS variables written by its
 * frame callback, never by a React render.
 *
 * W08-21: the grid is drawn once and moved by transform. Its element is a
 * tiled layer larger than the canvas, rastered at a fixed tile pitch, then
 * translated by the offset (snapped to one period, so it always covers the
 * canvas) and scaled to the on-screen pitch. A camera step only changes the
 * layer's transform, which the compositor applies without a new raster. A
 * dot keeps its 1.1 px radius only while the scale stays near 1, so the
 * octave of pitches [18, 36) is split into TILE_STEPS bands, each with its
 * own fixed tile pitch at the band's centre: the scale stays within
 * 2^(±1/(2·TILE_STEPS)), so a dot's radius stays within 1.1 px ± 0.1 px,
 * and the layer is rastered again only when the pitch crosses into another
 * band (four times an octave), never while it pans or zooms inside one.
 */
export const GRID_UNIT = 24;
export const MIN_PITCH = 18;
export const MAX_PITCH = 36;
/** Tile pitches per octave of on-screen pitch. */
export const TILE_STEPS = 4;

/**
 * pitch: the dots' on-screen spacing (px). ox, oy: the lattice's offset, in
 * [0, pitch). tile: the fixed pitch the layer is rastered at. scale: the
 * layer's scale, pitch / tile. alpha: the grid's opacity.
 */
export type DotGrid = { pitch: number; ox: number; oy: number; alpha: number; tile: number; scale: number };

const mod = (v: number, m: number) => ((v % m) + m) % m;

/** The fixed tile pitch for an on-screen pitch in [MIN_PITCH, MAX_PITCH). */
export function tilePitch(pitch: number): number {
  const band = Math.min(TILE_STEPS - 1, Math.max(0, Math.floor(Math.log2(pitch / MIN_PITCH) * TILE_STEPS)));
  return Math.round(MIN_PITCH * 2 ** ((band + 0.5) / TILE_STEPS) * 1000) / 1000;
}

export function dotGrid(view: { x: number; y: number; s: number }): DotGrid {
  let pitch = GRID_UNIT * view.s;
  if (!(pitch > 0) || !Number.isFinite(pitch)) pitch = GRID_UNIT;
  while (pitch < MIN_PITCH) pitch *= 2;
  while (pitch >= MAX_PITCH) pitch /= 2;
  const tile = tilePitch(pitch);
  return {
    pitch,
    ox: mod(view.x, pitch),
    oy: mod(view.y, pitch),
    alpha: Math.max(0.35, Math.min(1, (view.s - 0.15) / 0.5)),
    tile,
    scale: pitch / tile,
  };
}

/**
 * Writes the grid's variables on its own element (only when they change).
 * `--gs`, `--gox`, `--goy` and `--gm` feed only the layer's transform, and
 * `--ga` its opacity: neither repaints it. `--gt`, the tile pitch, is its
 * background size, written only when the band changes.
 */
export function writeDotGrid(el: HTMLElement, g: DotGrid, last: { key: string; tile?: string }) {
  const key = `${g.pitch.toFixed(3)}|${g.ox.toFixed(2)}|${g.oy.toFixed(2)}|${g.alpha.toFixed(2)}`;
  if (key === last.key) return;
  last.key = key;
  const tile = `${g.tile.toFixed(3)}px`;
  if (tile !== last.tile) {
    last.tile = tile;
    el.style.setProperty('--gt', tile);
  }
  el.style.setProperty('--gs', `${g.pitch.toFixed(3)}px`);
  el.style.setProperty('--gm', g.scale.toFixed(5));
  el.style.setProperty('--gox', `${g.ox.toFixed(2)}px`);
  el.style.setProperty('--goy', `${g.oy.toFixed(2)}px`);
  el.style.setProperty('--ga', g.alpha.toFixed(2));
}
