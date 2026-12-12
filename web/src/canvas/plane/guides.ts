import type { CameraStore } from '../camera/store';
import type { Guide } from '../snap/snap';
import type { Rect } from '../types';

/**
 * Snapping guides and the marquee, drawn in the screen-space overlay so they
 * stay crisp at any zoom (C §3.2). Imperative: a drag repaints them each
 * frame without React.
 */
const SVG = 'http://www.w3.org/2000/svg';

export function makeGuidePainter(svg: SVGSVGElement, camera: CameraStore): (guides: readonly Guide[]) => void {
  return (guides) => {
    while (svg.firstChild) svg.firstChild.remove();
    for (const g of guides) {
      const a = g.axis === 'x' ? camera.toScreen({ x: g.at, y: g.from }) : camera.toScreen({ x: g.from, y: g.at });
      const b = g.axis === 'x' ? camera.toScreen({ x: g.at, y: g.to }) : camera.toScreen({ x: g.to, y: g.at });
      const l = document.createElementNS(SVG, 'line');
      l.setAttribute('x1', String(a.x));
      l.setAttribute('y1', String(a.y));
      l.setAttribute('x2', String(b.x));
      l.setAttribute('y2', String(b.y));
      l.setAttribute('class', `cv-guide cv-guide-${g.kind}`);
      l.dataset.guide = g.kind;
      svg.append(l);
      if (g.kind === 'gap' && g.size !== undefined) {
        const t = document.createElementNS(SVG, 'text');
        t.setAttribute('x', String((a.x + b.x) / 2));
        t.setAttribute('y', String((a.y + b.y) / 2 - 4));
        t.setAttribute('class', 'cv-guide-label');
        t.textContent = String(g.size);
        svg.append(t);
      }
    }
  };
}

/** The marquee box, in stage px. */
export function paintMarquee(el: HTMLElement, r: Rect | null): void {
  if (!r) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.style.transform = `translate(${r.x}px, ${r.y}px)`;
  el.style.width = `${r.w}px`;
  el.style.height = `${r.h}px`;
}
