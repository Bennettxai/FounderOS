import * as React from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeTokens, useGraphTokens, KG_TOKENS } from '@/graph/engine/tokens';

/**
 * M07-U05: the renderer reads computed token values once per change of
 * data-ground or data-accent on <html> (a MutationObserver), never per frame.
 */
function Probe({ onRender }: { onRender: (ground: string) => void }) {
  const t = useGraphTokens();
  onRender(t.ground);
  return <span data-ground-seen={t.ground} />;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  document.documentElement.removeAttribute('data-ground');
  document.documentElement.removeAttribute('data-accent');
});

describe('graph tokens', () => {
  it('re-reads the tokens once per ground or accent change', async () => {
    const html = document.documentElement;
    html.setAttribute('data-ground', 'grey');
    html.setAttribute('data-accent', 'ice');
    const spy = vi.spyOn(window, 'getComputedStyle');
    const seen: string[] = [];
    render(<Probe onRender={(g) => seen.push(g)} />);
    const initial = spy.mock.calls.length;
    expect(initial).toBe(1);
    await act(async () => {
      html.setAttribute('data-ground', 'black');
      await tick();
    });
    expect(spy.mock.calls.length).toBe(initial + 1);
    expect(seen[seen.length - 1]).toBe('black');
    await act(async () => {
      html.setAttribute('data-accent', 'lime');
      await tick();
    });
    expect(spy.mock.calls.length).toBe(initial + 2);
    // Other attributes, or the same value again, read nothing.
    await act(async () => {
      html.setAttribute('data-other', 'x');
      html.setAttribute('data-ground', 'black');
      await tick();
    });
    expect(spy.mock.calls.length).toBe(initial + 2);
  });

  it('reads every graph token', async () => {
    const got: string[][] = [];
    const stop = observeTokens((t) => got.push(KG_TOKENS.filter((k) => k in t)));
    document.documentElement.setAttribute('data-ground', 'white');
    await tick();
    stop();
    expect(got).toHaveLength(1);
    expect(got[0]).toEqual([...KG_TOKENS]);
  });
});
