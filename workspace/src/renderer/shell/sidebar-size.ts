export type Edge = 'navigation' | 'workspaces' | 'terminals';

/** At 536px the canvas controls still fit. Below 884px side terminals already overlay it. */
export function boundsFor(edge: Edge, available: number) {
  if (edge === 'navigation') return { min: 148, max: 264, initial: 156, closed: 88, right: false };
  const right = edge === 'terminals';
  const min = right ? 348 : 220;
  const max = Math.max(min, Math.min(right ? 960 : 512, available - 536));
  const initial = Math.max(min, Math.min(max, right ? 600 : 272, Math.round(available * (right ? 0.36 : 0.2))));
  return { min, max, initial, closed: 0, right };
}
type Bounds = ReturnType<typeof boundsFor>;

export function preferredWidth(b: Bounds, saved: unknown): number {
  if (typeof saved !== 'number' || !Number.isFinite(saved) || saved <= 0) return b.initial;
  return Math.max(b.min, Math.min(b.max, Math.round(saved)));
}

export function dragWidth(b: Bounds, start: number, delta: number): number {
  const width = start + (b.right ? -delta : delta);
  // A short pull reopens the rail. Give a full-size panel room to stop at its minimum.
  const snap = start === b.closed ? b.closed + 16 : (b.min + b.closed) / 2;
  return width < snap ? b.closed : preferredWidth(b, width);
}

export function keyboardWidth(b: Bounds, width: number, key: string) {
  if (key === 'Home') return b.closed;
  if (key === 'End') return b.max;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return;
  const grow = (key === 'ArrowLeft') === b.right;
  if (!grow && width <= b.min) return b.closed;
  return preferredWidth(b, width + (grow ? 16 : -16));
}
