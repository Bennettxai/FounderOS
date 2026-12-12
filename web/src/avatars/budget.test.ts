import { afterEach, describe, expect, it, vi } from 'vitest';

/** W05-06: the loop budget, in isolation: at most 40 idle loops, the rest hold; busy states always run; off screen pauses. */
type Cb = (entries: { target: Element; isIntersecting: boolean }[]) => void;
let fire: Cb = () => {};

afterEach(() => {
  vi.resetModules();
  document.body.innerHTML = '';
});

async function load() {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: Cb) {
        fire = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  return import('./budget');
}

const flush = () => new Promise((r) => queueMicrotask(() => r(null)));

function avatars(n: number, state = 'idle') {
  return Array.from({ length: n }, () => {
    const el = document.createElement('span');
    el.setAttribute('data-state', state);
    document.body.append(el);
    return el;
  });
}

describe('avatar loop budget', () => {
  it('runs at most 40 idle loops and holds the rest', async () => {
    const b = await load();
    const els = avatars(60);
    els.forEach((el) => b.track(el));
    await flush();
    expect(els.filter((e) => e.getAttribute('data-loop') === 'on')).toHaveLength(b.MAX_IDLE_LOOPS);
    expect(els.filter((e) => e.getAttribute('data-loop') === 'hold')).toHaveLength(20);
    expect(b.runningIdleLoops()).toBe(40);
  });

  it('never holds talking, working or waiting', async () => {
    const b = await load();
    const idle = avatars(45);
    const busy = [...avatars(3, 'talking'), ...avatars(3, 'working'), ...avatars(3, 'waiting')];
    [...idle, ...busy].forEach((el) => b.track(el));
    await flush();
    expect(busy.every((e) => e.getAttribute('data-loop') === 'on')).toBe(true);
  });

  it('pauses off screen, and frees the slot for an idle avatar in view', async () => {
    const b = await load();
    const els = avatars(41);
    els.forEach((el) => b.track(el));
    await flush();
    expect(els[40]!.getAttribute('data-loop')).toBe('hold');
    fire([{ target: els[0]!, isIntersecting: false }]);
    await flush();
    expect(els[0]!.hasAttribute('data-offscreen')).toBe(true);
    expect(els[40]!.getAttribute('data-loop')).toBe('on');
  });

  it('marks a hidden tab on the root', async () => {
    const b = await load();
    b.track(avatars(1)[0]!);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(document.documentElement.hasAttribute('data-av-hidden')).toBe(true);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(document.documentElement.hasAttribute('data-av-hidden')).toBe(false);
  });
});
