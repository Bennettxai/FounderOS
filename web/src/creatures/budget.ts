/**
 * The DOM creature motion budget (B-brain.md §6.9; W05's MAX_IDLE_LOOPS
 * kept): at most 40 baked creatures animate on a page. Busy states
 * (talking, working, needs you) take the slots first, then idle and asleep
 * in mount order; the rest hold frame 0, their still pose. One shared
 * IntersectionObserver pauses off-screen ones; a hidden tab pauses all.
 * Everything here writes DOM attributes, never React state.
 */
import { FRAMES } from './bake';
import type { AgentState } from './rig';

export const MAX_ANIMATED = 40;

const BUSY: ReadonlySet<string> = new Set(['talking', 'working', 'needs_you']);

type Entry = { visible: boolean };
const entries = new Map<Element, Entry>();
let io: IntersectionObserver | null = null;
let queued = false;
let bound = false;

function observer(): IntersectionObserver | null {
  if (io || typeof IntersectionObserver === 'undefined') return io;
  io = new IntersectionObserver(
    (list) => {
      for (const e of list) {
        const en = entries.get(e.target);
        if (en) en.visible = e.isIntersecting;
      }
      schedule();
    },
    { rootMargin: '64px' },
  );
  return io;
}

function bindVisibility(): void {
  if (bound || typeof document === 'undefined') return;
  bound = true;
  const apply = () => document.documentElement.toggleAttribute('data-crt-hidden', document.visibilityState === 'hidden');
  document.addEventListener('visibilitychange', apply);
  apply();
}

function schedule(): void {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    recompute();
  });
}

const moves = (s: string) => (FRAMES[s as AgentState] ?? 1) > 1;

/** Hand out the 40 slots: busy first, then the rest in mount order. */
export function recompute(): void {
  const visible: Element[] = [];
  for (const [el, e] of entries) {
    el.toggleAttribute('data-offscreen', !e.visible);
    if (e.visible && moves(el.getAttribute('data-state') ?? 'idle')) visible.push(el);
    else if (el.getAttribute('data-loop') !== 'hold') el.setAttribute('data-loop', 'hold');
  }
  const order = [...visible.filter((el) => BUSY.has(el.getAttribute('data-state') ?? '')), ...visible.filter((el) => !BUSY.has(el.getAttribute('data-state') ?? ''))];
  order.forEach((el, i) => {
    const loop = i < MAX_ANIMATED ? 'on' : 'hold';
    if (el.getAttribute('data-loop') !== loop) el.setAttribute('data-loop', loop);
  });
}

/** Track a creature element; returns the untrack function. */
export function track(el: Element): () => void {
  bindVisibility();
  entries.set(el, { visible: true });
  observer()?.observe(el);
  schedule();
  return () => {
    entries.delete(el);
    io?.unobserve(el);
    schedule();
  };
}

/** A tracked creature's state changed. */
export function stateChanged(): void {
  schedule();
}

/** For tests: how many animate now. */
export function animatingCount(): number {
  let n = 0;
  for (const [el, e] of entries) if (e.visible && el.getAttribute('data-loop') === 'on') n++;
  return n;
}
