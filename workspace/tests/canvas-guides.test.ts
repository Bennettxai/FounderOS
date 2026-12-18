import { describe, expect, test } from 'vitest';
import { alignCard } from '../src/renderer/space/guides';

const card = { x: 0, y: 0, w: 100, h: 60 };

describe('canvas alignment', () => {
  test('matches a side and a centre, spanning the cards after both corrections', () => {
    const peer = { x: 103, y: -15, w: 160, h: 94 };
    const aligned = alignCard(card, [peer], 1);
    expect(aligned).toEqual({
      x: 3, y: 2,
      guides: [{ axis: 'x', at: 103, start: -15, end: 79 }, { axis: 'y', at: 32, start: 3, end: 263 }],
    });
    expect(card.x).toBe(0);
  });

  test('chooses nearest anchors within six screen pixels regardless of zoom', () => {
    const peers = [{ ...card, x: 110, y: 240 }, { ...card, x: 91, y: 380 }];
    expect(alignCard(card, peers, 0.5)).toMatchObject({ x: -9, y: 0 });
    expect(alignCard(card, peers, 1)).toEqual({ x: 0, y: 0, guides: [] });
    expect(alignCard(card, [{ ...card, x: 104, y: 42 }], 2).guides).toHaveLength(0);
    expect(alignCard(card, [], 0.2).guides).toHaveLength(0);
  });
});
