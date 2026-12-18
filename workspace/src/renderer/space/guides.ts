import type { Rect } from '../build/viewport';

export type Guide = { axis: 'x' | 'y'; at: number; start: number; end: number };

/** Match the closest pair of edges or centres within six screen pixels per axis. */
export function alignCard(card: Rect, peers: Rect[], zoom: number) {
  const position = { x: card.x, y: card.y };
  const guides: Guide[] = [];
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? 'w' : 'h';
    let match: { delta: number; at: number; peer: Rect } | undefined;
    for (const peer of peers) {
      for (const from of [0, card[size] / 2, card[size]]) {
        for (const to of [0, peer[size] / 2, peer[size]]) {
          const at = peer[axis] + to;
          const delta = at - (card[axis] + from);
          if (Math.abs(delta) * zoom > 6 || (match && Math.abs(delta) >= Math.abs(match.delta))) continue;
          match = { delta, at, peer };
        }
      }
    }
    if (!match) continue;
    position[axis] += match.delta;
    const other = axis === 'x' ? 'y' : 'x';
    const length = axis === 'x' ? 'h' : 'w';
    guides.push({ axis, at: match.at, start: match.peer[other], end: match.peer[other] + match.peer[length] });
  }
  for (const guide of guides) {
    const vertical = guide.axis === 'x';
    const start = vertical ? position.y : position.x;
    guide.start = Math.min(guide.start, start);
    guide.end = Math.max(guide.end, start + (vertical ? card.h : card.w));
  }
  return { ...position, guides };
}
