import { describe, expect, test } from 'vitest';
import { BOTTOM_SLACK_PX, isAtBottom } from '../src/renderer/build/scroll-follow';

const box = (scrollTop: number, scrollHeight = 1000, clientHeight = 400) => ({ scrollTop, scrollHeight, clientHeight });

describe('isAtBottom: does the chat log follow new text?', () => {
  test('at the very end, and within a line or so of it', () => {
    expect(isAtBottom(box(600))).toBe(true);
    expect(isAtBottom(box(600 - BOTTOM_SLACK_PX))).toBe(true);
    expect(isAtBottom(box(599.5))).toBe(true); // fractional positions on scaled displays
  });

  test('not once the reader has scrolled up past that', () => {
    expect(isAtBottom(box(600 - BOTTOM_SLACK_PX - 1))).toBe(false);
    expect(isAtBottom(box(0))).toBe(false);
  });

  test('a log that does not fill its box is always at the bottom', () => {
    expect(isAtBottom(box(0, 300, 400))).toBe(true);
    expect(isAtBottom(box(0, 400, 400))).toBe(true);
  });

  test('the slack can be set', () => {
    expect(isAtBottom(box(590), 0)).toBe(false);
    expect(isAtBottom(box(590), 10)).toBe(true);
  });
});
