import type { Rect } from '../types';

/** Write a window's world rect to its element (gestures, the engine, a frame's render). */
export function writeRect(el: HTMLElement, r: Rect): void {
  el.style.transform = `translate3d(${r.x}px, ${r.y}px, 0)`;
  el.style.width = `${r.w}px`;
  el.style.height = `${r.h}px`;
}
