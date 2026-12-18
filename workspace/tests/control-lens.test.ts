import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { installControlLens, lensPoint } from '../src/renderer/control-lens';

afterEach(() => { vi.unstubAllGlobals(); });

test('pointer light stays under the mouse at any canvas zoom', () => {
  for (const zoom of [0.2, 1, 2.5]) {
    const box = { left: 135, top: 30, width: 120 * zoom, height: 28 * zoom };
    expect(lensPoint(box, 135 + 90 * zoom, 30 + 7 * zoom)).toEqual([75, 25]);
  }
});

test('a moving or hidden control cannot send the light outside its face', () => {
  const box = { left: 60, top: 40, width: 120, height: 32 };
  expect(lensPoint(box, 10, 100)).toEqual([0, 100]);
  expect(lensPoint({ ...box, width: 0, height: 0 }, 60, 40)).toEqual([50, 50]);
});

test('one delegated listener for the window, none after unmount or with Reduce Motion', () => {
  const classList = { add: vi.fn(), remove: vi.fn() };
  const doc = Object.assign(new EventTarget(), { body: { classList } });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', new EventTarget());
  const count = () => getEventListeners(doc, 'pointermove').length;
  const stop = installControlLens(false);
  expect(count()).toBe(1);
  stop?.();
  expect(count()).toBe(0);
  expect(classList.remove).toHaveBeenCalledWith('desktop-motion');
  installControlLens(true);
  expect(count()).toBe(0);
  expect(classList.add).toHaveBeenCalledTimes(1);
});

test('tilt is confined to the light and child content, keeping drag and click targets stationary', () => {
  const css = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const tilted = [...css.matchAll(/([^{}]+)\{[^{}]*perspective\(/g)].map(rule => rule[1]!);
  expect(tilted.length).toBeGreaterThan(0);
  for (const selector of tilted) expect(selector).toMatch(/::after|>\s/);
  expect(css).toMatch(/&::after\s*\{[^}]*pointer-events:\s*none/);
});
