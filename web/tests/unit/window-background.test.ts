import { afterEach, describe, expect, it, vi } from 'vitest';
import { groundColour, startWindowBackgroundSync } from '@/app/shell/window-background';

// W02-18: the page sends its ground's --g-bg to the Mac shell on every change.

function setGround(ground: string, bg: string) {
  document.documentElement.style.setProperty('--g-bg', bg);
  document.documentElement.setAttribute('data-ground', ground);
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('startWindowBackgroundSync', () => {
  let stop: () => void = () => {};
  afterEach(() => {
    stop();
    document.documentElement.removeAttribute('data-ground');
    document.documentElement.style.removeProperty('--g-bg');
  });

  it('sends the current colour, then each change, once per colour', async () => {
    setGround('grey', '#18191d');
    const sent: string[] = [];
    stop = startWindowBackgroundSync(document, { setWindowBackground: (c) => void sent.push(c) });
    expect(sent).toEqual(['#18191d']);
    setGround('white', ' #E8E8EB ');
    await flush();
    setGround('black', '#030304');
    await flush();
    // dots has the same --g-bg as black: nothing new to send.
    setGround('dots', '#030304');
    await flush();
    expect(sent).toEqual(['#18191d', '#e8e8eb', '#030304']);
  });

  it('does nothing in a browser, and survives a shell without the handler', async () => {
    setGround('grey', '#18191d');
    expect(() => startWindowBackgroundSync(document, undefined)()).not.toThrow();
    const reject = vi.fn(() => Promise.reject(new Error('No handler registered')));
    stop = startWindowBackgroundSync(document, { setWindowBackground: reject });
    await flush();
    expect(reject).toHaveBeenCalledWith('#18191d');
  });

  it('never sends a value that is not #rrggbb', () => {
    setGround('grey', 'rgb(1, 2, 3)');
    expect(groundColour(document)).toBeNull();
    const sent: string[] = [];
    stop = startWindowBackgroundSync(document, { setWindowBackground: (c) => void sent.push(c) });
    expect(sent).toEqual([]);
  });
});
