import { describe, expect, test, vi } from 'vitest';
import { createPaneSignals } from '../src/renderer/terminal/pane-signals';

describe('pane signals: what a running terminal reports about itself', () => {
  test('nothing is known about a pane until it says something', () => {
    const signals = createPaneSignals();
    expect(signals.get('p1')).toEqual({ title: undefined, ended: false });
    expect(signals.titleSource('p1').getSnapshot()).toBeUndefined();
  });

  test('a title reaches whoever subscribed to that pane, and nobody else', () => {
    const signals = createPaneSignals();
    const p1 = vi.fn();
    const p2 = vi.fn();
    signals.titleSource('p1').subscribe(p1);
    signals.titleSource('p2').subscribe(p2);

    signals.setTitle('p1', '  vim notes.md  ');
    expect(signals.titleSource('p1').getSnapshot()).toBe('vim notes.md');
    expect(p1).toHaveBeenCalledTimes(1);
    expect(p2).not.toHaveBeenCalled();
  });

  test('an empty title means the pane has none', () => {
    const signals = createPaneSignals();
    signals.setTitle('p1', 'zsh');
    signals.setTitle('p1', '   ');
    expect(signals.titleSource('p1').getSnapshot()).toBeUndefined();
  });

  test('saying the same thing twice does not wake anyone', () => {
    const signals = createPaneSignals();
    const cb = vi.fn();
    signals.subscribe('p1', cb);
    signals.setTitle('p1', 'zsh');
    signals.setTitle('p1', 'zsh');
    signals.setEnded('p1', true);
    signals.setEnded('p1', true);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  test('the snapshot is the same object until something changes (useSyncExternalStore needs that)', () => {
    const signals = createPaneSignals();
    expect(signals.get('p1')).toBe(signals.get('p1'));
    signals.setEnded('p1', true);
    const ended = signals.get('p1');
    expect(ended).toEqual({ title: undefined, ended: true });
    expect(signals.get('p1')).toBe(ended);
  });

  test('unsubscribing stops the calls', () => {
    const signals = createPaneSignals();
    const cb = vi.fn();
    const off = signals.titleSource('p1').subscribe(cb);
    off();
    signals.setTitle('p1', 'zsh');
    expect(cb).not.toHaveBeenCalled();
  });

  test('clear forgets the pane and says so', () => {
    const signals = createPaneSignals();
    const cb = vi.fn();
    signals.subscribe('p1', cb);
    signals.setTitle('p1', 'zsh');
    signals.setEnded('p1', true);
    signals.clear('p1');
    expect(signals.get('p1')).toEqual({ title: undefined, ended: false });
    expect(cb).toHaveBeenCalledTimes(3);
    // Clearing a pane nobody heard of is not news.
    signals.clear('p9');
    expect(cb).toHaveBeenCalledTimes(3);
  });

  test('allEnded: true only when every one of the panes has ended', () => {
    const signals = createPaneSignals();
    signals.setEnded('a', true);
    expect(signals.allEnded(['a'])).toBe(true);
    expect(signals.allEnded(['a', 'b'])).toBe(false);
    expect(signals.allEnded([])).toBe(false);
  });

  test('subscribeAll hears about every pane', () => {
    const signals = createPaneSignals();
    const cb = vi.fn();
    const off = signals.subscribeAll(cb);
    signals.setTitle('a', 'x');
    signals.setEnded('b', true);
    expect(cb).toHaveBeenCalledTimes(2);
    off();
    signals.setTitle('a', 'y');
    expect(cb).toHaveBeenCalledTimes(2);
  });
});
