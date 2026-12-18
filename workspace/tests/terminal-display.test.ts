import { describe, expect, test } from 'vitest';
import { createTerminalDisplay, TERMINAL_OPTIONS } from '../src/renderer/terminal/theme';

describe('Terminal appearance', () => {
  test('font and cursor preferences survive a restart without replacing other xterm options', () => {
    let raw: string | null = null;
    const storage = { getItem: () => raw, setItem: (_: string, next: string) => { raw = next; } };
    const prefs = createTerminalDisplay(storage);
    expect(prefs.getState()).toEqual({ fontSize: 13, cursorStyle: 'block', cursorBlink: true });
    prefs.setState({ fontSize: 18, cursorStyle: 'bar', cursorBlink: false });
    expect(createTerminalDisplay(storage).getState()).toEqual({ fontSize: 18, cursorStyle: 'bar', cursorBlink: false });
    expect(TERMINAL_OPTIONS.fontSize).toBe(13);
  });

  test('stored data cannot replace the theme, disable scrollback or exceed zoom limits', () => {
    const read = (raw: string) => createTerminalDisplay({ getItem: () => raw, setItem() {} }).getState();
    expect(read('{"fontSize":500,"cursorStyle":"line","cursorBlink":"false","theme":{},"scrollback":0}'))
      .toEqual({ fontSize: 13, cursorStyle: 'block', cursorBlink: true });
    expect(read('{"fontSize":8,"cursorStyle":"underline","cursorBlink":false}'))
      .toEqual({ fontSize: 13, cursorStyle: 'underline', cursorBlink: false });
    expect(read('{"fontSize":13.5}').fontSize).toBe(13);
    expect(read('null').fontSize).toBe(13);
    expect(read('{').fontSize).toBe(13);
  });

  test('a denied storage write does not prevent an in-memory change', () => {
    const denied = () => { throw new Error('unavailable'); };
    const prefs = createTerminalDisplay({ getItem: denied, setItem: denied });
    prefs.setState({ fontSize: 17 });
    expect(prefs.getState().fontSize).toBe(17);
  });
});
