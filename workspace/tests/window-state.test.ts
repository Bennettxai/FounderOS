import { describe, expect, test } from 'vitest';
import { parseSavedWindow, restoreBounds, serializeWindow } from '../src/main/window-state';

const MIN = { width: 1024, height: 640 };
const LAPTOP = { x: 0, y: 25, width: 1728, height: 1050 };
const EXTERNAL = { x: 1728, y: 0, width: 2560, height: 1415 };

describe('parseSavedWindow', () => {
  test('round-trips what serializeWindow wrote', () => {
    const saved = { bounds: { x: 40, y: 60, width: 1500, height: 950 }, maximized: false };
    expect(parseSavedWindow(serializeWindow(saved))).toEqual(saved);
  });

  test('anything else is no saved window: bad JSON, wrong shape, silly numbers', () => {
    expect(parseSavedWindow('')).toBeNull();
    expect(parseSavedWindow('{nope')).toBeNull();
    expect(parseSavedWindow('{"bounds":{"x":0,"y":0,"width":"wide","height":900},"maximized":false}')).toBeNull();
    expect(parseSavedWindow('{"bounds":{"x":0,"y":0,"width":-5,"height":900},"maximized":false}')).toBeNull();
    expect(parseSavedWindow('{"bounds":{"x":0,"y":0,"width":1e9,"height":900},"maximized":false}')).toBeNull();
    expect(parseSavedWindow('[1,2,3]')).toBeNull();
  });
});

describe('restoreBounds: where the window reopens', () => {
  test('nothing saved means the default placement', () => {
    expect(restoreBounds(null, [LAPTOP], MIN)).toBeNull();
  });

  test('a window still on a display comes back where it was', () => {
    const bounds = { x: 100, y: 80, width: 1400, height: 900 };
    expect(restoreBounds({ bounds, maximized: false }, [LAPTOP], MIN)).toEqual(bounds);
  });

  test('a window on a second display comes back there while it is plugged in', () => {
    const bounds = { x: 2000, y: 100, width: 1600, height: 1000 };
    expect(restoreBounds({ bounds, maximized: false }, [LAPTOP, EXTERNAL], MIN)).toEqual(bounds);
  });

  test('a window left on a display that is gone falls back to the default', () => {
    const bounds = { x: 2000, y: 100, width: 1600, height: 1000 };
    expect(restoreBounds({ bounds, maximized: false }, [LAPTOP], MIN)).toBeNull();
  });

  test('a window mostly off the edge falls back too (its title bar could be unreachable)', () => {
    expect(restoreBounds({ bounds: { x: 1700, y: 1040, width: 1400, height: 900 }, maximized: false }, [LAPTOP], MIN)).toBeNull();
  });

  test('never smaller than the minimum, never larger than its display', () => {
    const small = restoreBounds({ bounds: { x: 100, y: 80, width: 300, height: 200 }, maximized: false }, [LAPTOP], MIN);
    expect(small).toMatchObject({ width: MIN.width, height: MIN.height });
    const huge = restoreBounds({ bounds: { x: 0, y: 25, width: 5000, height: 4000 }, maximized: false }, [LAPTOP], MIN);
    expect(huge).toEqual(LAPTOP);
  });

  test('no displays reported means the default', () => {
    expect(restoreBounds({ bounds: { x: 0, y: 0, width: 1400, height: 900 }, maximized: false }, [], MIN)).toBeNull();
  });
});
