import { alwaysAnimates, hasIdleLoop, type AvatarState } from './state';

/**
 * The motion budget (W05 §3.2): one shared IntersectionObserver pauses
 * off-screen avatars (data-offscreen), a hidden tab pauses every avatar
 * (:root[data-av-hidden]), and at most MAX_IDLE_LOOPS idle loops run on a
 * page; past that, idle avatars hold their pose (data-loop="hold") while
 * talking, working and waiting still animate. Everything here writes DOM
 * attributes directly, so none of it causes a React render.
 */
export const MAX_IDLE_LOOPS = 40;

type Entry = { visible: boolean };
const entries = new Map<Element, Entry>();
let io: IntersectionObserver | null = null;
let queued = false;
let visibilityBound = false;

function observer(): IntersectionObserver | null {
  if (io || typeof IntersectionObserver === 'undefined') return io;
  io = new IntersectionObserver(
    (list) => {
      for (const e of list) {
        const entry = entries.get(e.target);
        if (entry) entry.visible = e.isIntersecting;
      }
      schedule();
    },
    { rootMargin: '64px' },
  );
  return io;
}

function bindVisibility() {
  if (visibilityBound || typeof document === 'undefined') return;
  visibilityBound = true;
  const apply = () => {
    if (document.visibilityState === 'hidden') document.documentElement.setAttribute('data-av-hidden', '');
    else document.documentElement.removeAttribute('data-av-hidden');
  };
  document.addEventListener('visibilitychange', apply);
  apply();
}

function schedule() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    recompute();
  });
}

/** Assign loops: visible idle avatars in mount order get the first 40. */
export function recompute(): void {
  let idle = 0;
  for (const [el, e] of entries) {
    if (!e.visible) {
      if (!el.hasAttribute('data-offscreen')) el.setAttribute('data-offscreen', '');
      continue;
    }
    if (el.hasAttribute('data-offscreen')) el.removeAttribute('data-offscreen');
    const state = (el.getAttribute('data-state') ?? 'idle') as AvatarState;
    let loop = 'on';
    if (hasIdleLoop(state) && !alwaysAnimates(state)) {
      loop = idle < MAX_IDLE_LOOPS ? 'on' : 'hold';
      idle++;
    }
    if (el.getAttribute('data-loop') !== loop) el.setAttribute('data-loop', loop);
  }
}

/** Track an avatar element; returns the untrack function. */
export function track(el: Element): () => void {
  bindVisibility();
  // Visible until the observer says otherwise, so a first paint isn't paused.
  entries.set(el, { visible: true });
  observer()?.observe(el);
  schedule();
  return () => {
    entries.delete(el);
    io?.unobserve(el);
    schedule();
  };
}

/** A tracked avatar's state changed: its loop may need to start or hold. */
export function stateChanged(): void {
  schedule();
}

/** For tests: how many idle loops run now. */
export function runningIdleLoops(): number {
  let n = 0;
  for (const [el, e] of entries) if (e.visible && el.getAttribute('data-loop') === 'on' && hasIdleLoop((el.getAttribute('data-state') ?? 'idle') as AvatarState)) n++;
  return n;
}
