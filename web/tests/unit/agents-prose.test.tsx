import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { insertComposerRef, removeComposerRef, takeComposerRefs, useComposerRefs } from '@/modules/agents/composer-refs';
import { ProseRefsContext, RichText, proseTokens, refMarkdown } from '@/modules/agents/prose';

afterEach(cleanup);

/** M02 §6 and §3.8 through M05: refs and times in chat text, and ref chips in the composer. */
describe('proseTokens', () => {
  it('turns fos-ref links into refs, with version and time, and leaves a malformed one as its label', () => {
    expect(proseTokens('Look at [Austin reel v3 · 0:14](fos-ref:edit/e-austin?v=3&t=14000) first')).toEqual([
      { kind: 'text', text: 'Look at ' },
      { kind: 'ref', label: 'Austin reel v3 · 0:14', ref: { kind: 'edit', id: 'e-austin', version: 3, t: 14000 } },
      { kind: 'text', text: ' first' },
    ]);
    expect(proseTokens('[Bad](fos-ref:edit/x?t=soon) and [Odd](fos-ref:EDIT/x)')).toEqual([{ kind: 'text', text: 'Bad and Odd' }]);
    expect(proseTokens('[docs](https://example.com)')).toEqual([{ kind: 'text', text: '[docs](https://example.com)' }]);
  });

  it('with times on, m:ss and h:mm:ss become times; ratios, clock times and bad seconds stay text', () => {
    const t = proseTokens('The pause at 0:21 and the cut at 1:02:03. Not 16:9, 10:30am, 1:75 or 3:004.', { times: true });
    expect(t.filter((x) => x.kind === 'time')).toEqual([
      { kind: 'time', text: '0:21', ms: 21_000 },
      { kind: 'time', text: '1:02:03', ms: 3_723_000 },
    ]);
    expect(t.map((x) => (x.kind === 'time' ? `<${x.text}>` : x.kind === 'text' ? x.text : '')).join('')).toBe('The pause at <0:21> and the cut at <1:02:03>. Not 16:9, 10:30am, 1:75 or 3:004.');
    expect(proseTokens('at 0:21', {})).toEqual([{ kind: 'text', text: 'at 0:21' }]);
  });

  it('a ref round-trips through refMarkdown', () => {
    const md = refMarkdown({ label: 'Austin [reel]', kind: 'edit', id: 'e1', version: 3 });
    expect(md).toBe('[Austin  reel](fos-ref:edit/e1?v=3)');
    expect(proseTokens(md)[0]).toMatchObject({ kind: 'ref', ref: { kind: 'edit', id: 'e1', version: 3 } });
  });
});

describe('RichText', () => {
  it('stays plain with no refs from the thread', () => {
    render(<RichText text="Cut at 0:14 in [Austin reel](fos-ref:edit/e1)" times />);
    expect(screen.queryAllByTestId('ref-chip')).toHaveLength(0);
    expect(document.body.textContent).toBe('Cut at 0:14 in Austin reel');
  });

  it('with onTime and onRef, times and refs are chips that call back', () => {
    const onTime = vi.fn();
    const onRef = vi.fn();
    render(
      <ProseRefsContext.Provider value={{ onTime, onRef }}>
        <RichText text="Cut at 0:14 in [Austin reel](fos-ref:edit/e1?v=2)" times />
        <p data-testid="user">
          <RichText text="me at 0:14" />
        </p>
      </ProseRefsContext.Provider>,
    );
    const chips = screen.getAllByTestId('ref-chip');
    expect(chips.map((c) => c.textContent)).toEqual(['0:14', 'Austin reel']);
    fireEvent.click(chips[0]!);
    expect(onTime).toHaveBeenCalledWith(14_000);
    fireEvent.click(chips[1]!);
    expect(onRef).toHaveBeenCalledWith({ kind: 'edit', id: 'e1', version: 2 });
    // Prose without `times` (a user's message) keeps its times as text.
    expect(screen.getByTestId('user').textContent).toBe('me at 0:14');
  });
});

describe('composer refs', () => {
  it('insert once, remove by index, and the send takes them as the message lead', () => {
    const { result } = renderHook(() => useComposerRefs('t1'));
    act(() => {
      insertComposerRef('t1', { kind: 'edit', id: 'e1', label: 'Austin reel' });
      insertComposerRef('t1', { kind: 'edit', id: 'e1', label: 'Austin reel' });
      insertComposerRef('t1', { kind: 'shot', id: 's1', label: 'Austin 0:16' });
    });
    expect(result.current.map((r) => r.id)).toEqual(['e1', 's1']);
    act(() => removeComposerRef('t1', 1));
    expect(result.current.map((r) => r.id)).toEqual(['e1']);
    let lead = '';
    act(() => {
      lead = takeComposerRefs('t1');
    });
    expect(lead).toBe('[Austin reel](fos-ref:edit/e1)');
    expect(result.current).toEqual([]);
    expect(takeComposerRefs('t1')).toBe('');
  });
});
