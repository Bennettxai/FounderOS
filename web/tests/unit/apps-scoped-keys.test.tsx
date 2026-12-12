import * as React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WindowEnvProvider } from '@/modules/apps/window/environment';
import { useScopedKeys } from '@/modules/apps/window/scoped-keys';

/**
 * P-14 (P-apps.md §6.4, CR75): a module's keyboard shortcuts fire only while
 * focus is inside its window. Two "module screens" listen on window, as
 * Blueprint, Funnel and Content Lab do; only the focused window's handler runs,
 * and on a page (no window) the handler always runs.
 */
function Screen({ name, onKey }: { name: string; onKey: (name: string, key: string) => void }) {
  const scoped = useScopedKeys();
  React.useEffect(() => {
    const on = scoped((e: KeyboardEvent) => onKey(name, e.key));
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [scoped, name, onKey]);
  return <p>{name}</p>;
}

const env = (windowId: string, focused: boolean) => ({ windowId, focused, readOnly: false });

afterEach(cleanup);

describe('P-14: shortcuts scoped to the focused window', () => {
  it('only the focused window hears a key', () => {
    const seen = vi.fn();
    const { rerender } = render(
      <>
        <WindowEnvProvider value={env('w-funnel', true)}>
          <Screen name="funnel" onKey={seen} />
        </WindowEnvProvider>
        <WindowEnvProvider value={env('w-blueprint', false)}>
          <Screen name="blueprint" onKey={seen} />
        </WindowEnvProvider>
      </>,
    );
    fireEvent.keyDown(window, { key: 'f' });
    expect(seen.mock.calls).toEqual([['funnel', 'f']]);

    // Focus moves to Blueprint: the listener registered once follows it.
    seen.mockClear();
    rerender(
      <>
        <WindowEnvProvider value={env('w-funnel', false)}>
          <Screen name="funnel" onKey={seen} />
        </WindowEnvProvider>
        <WindowEnvProvider value={env('w-blueprint', true)}>
          <Screen name="blueprint" onKey={seen} />
        </WindowEnvProvider>
      </>,
    );
    fireEvent.keyDown(window, { key: 'i' });
    expect(seen.mock.calls).toEqual([['blueprint', 'i']]);
  });

  it('no window focused: no module shortcut fires', () => {
    const seen = vi.fn();
    render(
      <WindowEnvProvider value={env('w1', false)}>
        <Screen name="lab" onKey={seen} />
      </WindowEnvProvider>,
    );
    fireEvent.keyDown(window, { key: '/' });
    expect(seen).not.toHaveBeenCalled();
  });

  it('on a page the shortcut always fires', () => {
    const seen = vi.fn();
    render(<Screen name="funnel" onKey={seen} />);
    fireEvent.keyDown(window, { key: '/' });
    expect(seen).toHaveBeenCalledWith('funnel', '/');
  });

  it('the wrapper is stable across renders', () => {
    const got: unknown[] = [];
    function Probe({ n }: { n: number }) {
      got.push(useScopedKeys());
      return <p>{n}</p>;
    }
    const { rerender } = render(<Probe n={1} />);
    rerender(<Probe n={2} />);
    expect(got[0]).toBe(got[1]);
  });
});
