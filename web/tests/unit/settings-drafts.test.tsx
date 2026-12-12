import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { anyDirty, defineSaver, discardAll, resetDrafts, saveAll, useDraft } from '@/modules/settings/drafts';

afterEach(() => resetDrafts());

describe('settings drafts (the save bar)', () => {
  it('follows the server until edited, then keeps the edit across unmounts', async () => {
    const save = vi.fn(async () => {});
    defineSaver<{ t: string }>('t-form', save);
    const { result, rerender, unmount } = renderHook(({ server }) => useDraft('t-form', server), { initialProps: { server: { t: 'a' } } });
    expect(result.current[0]).toEqual({ t: 'a' });
    rerender({ server: { t: 'b' } });
    expect(result.current[0]).toEqual({ t: 'b' });
    act(() => result.current[1]({ t: 'edited' }));
    expect(anyDirty()).toBe(true);
    unmount();
    // The tab is gone; the draft and the save bar stay.
    expect(anyDirty()).toBe(true);
    await act(async () => saveAll());
    expect(save).toHaveBeenCalledWith({ t: 'edited' });
    expect(anyDirty()).toBe(false);
  });

  it('discard puts the initial value back; a failed save keeps the draft', async () => {
    defineSaver<{ t: string }>('f-form', async () => {
      throw new Error('nope');
    });
    const { result } = renderHook(() => useDraft('f-form', { t: 'a' }));
    act(() => result.current[1]({ t: 'x' }));
    await expect(saveAll()).rejects.toThrow('nope');
    expect(anyDirty()).toBe(true);
    act(() => discardAll());
    expect(result.current[0]).toEqual({ t: 'a' });
    expect(anyDirty()).toBe(false);
  });
});
