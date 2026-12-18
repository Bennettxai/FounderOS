import { describe, expect, test } from 'vitest';
import { boundsFor, dragWidth, keyboardWidth, preferredWidth } from '../src/renderer/shell/sidebar-size';

describe('Build sidebar borders', () => {
  const left = boundsFor('workspaces', 1260);
  const right = boundsFor('terminals', 1150);
  const screens = boundsFor('navigation', 1440);

  test('drag either way from a fixed starting edge, including back from closed', () => {
    expect(dragWidth(left, 260, 48)).toBe(308);
    expect(dragWidth(left, 260, -65)).toBe(left.min);
    expect(dragWidth(left, 260, -204)).toBe(0);
    expect(dragWidth(left, 0, 2)).toBe(0);
    expect(dragWidth(left, 0, 30)).toBe(left.min);
    expect(dragWidth(left, 0, 298)).toBe(298);
    expect(dragWidth(right, 400, -48)).toBe(448);
    expect(dragWidth(right, 400, 330)).toBe(0);
    expect(dragWidth(right, 0, -26)).toBe(right.min);
  });

  test('the main navigation folds into an icon rail with room for macOS window controls', () => {
    expect(screens.closed).toBeGreaterThanOrEqual(80);
    expect(dragWidth(screens, 156, -90)).toBe(screens.closed);
    expect(dragWidth(screens, screens.closed, 110)).toBe(screens.closed + 110);
    expect(dragWidth(screens, 156, 500)).toBe(screens.max);
  });

  test('a wide saved panel cannot squeeze out the controls on a smaller display', () => {
    const build = 1024 - boundsFor('navigation', 1024).max;
    const ws = boundsFor('workspaces', build);
    expect(ws.min).toBeGreaterThanOrEqual(220);
    expect(ws.max).toBeGreaterThanOrEqual(ws.min);
    expect(build - preferredWidth(ws, 460)).toBeGreaterThanOrEqual(536);
    expect(1150 - preferredWidth(right, 1024)).toBeGreaterThanOrEqual(536);
    for (const value of [null, -5, '330px', Infinity, NaN, 0]) expect(preferredWidth(left, value)).toBe(left.initial);
    expect(preferredWidth(left, 304)).toBe(304);
  });

  test('keyboard resizing, folding and reopening follow the physical edge', () => {
    expect(keyboardWidth(left, 300, 'ArrowRight')).toBe(316);
    expect(keyboardWidth(right, 400, 'ArrowRight')).toBe(384);
    expect(keyboardWidth(right, right.min, 'ArrowRight')).toBe(0);
    expect(keyboardWidth(right, 0, 'ArrowLeft')).toBe(right.min);
    expect(keyboardWidth(left, 300, 'Home')).toBe(0);
    expect(keyboardWidth(left, 0, 'End')).toBe(left.max);
    expect(keyboardWidth(left, 300, 'Tab')).toBeUndefined();
  });
});
