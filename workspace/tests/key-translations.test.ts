import { describe, expect, test } from 'vitest';
import { decideTerminalKey, type KeyLike } from '../src/renderer/terminal/key-translations';

const key = (k: Partial<KeyLike> & { key: string }): KeyLike => ({
  code: '',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...k,
});

const mac = { isMac: true, hasSelection: false };

describe('decideTerminalKey on macOS (Paradev line-edit chords)', () => {
  test('Cmd+Left / Cmd+Right jump to line start / end', () => {
    expect(decideTerminalKey(key({ key: 'ArrowLeft', metaKey: true }), mac)).toEqual({ action: 'send', data: '\x01' });
    expect(decideTerminalKey(key({ key: 'ArrowRight', metaKey: true }), mac)).toEqual({ action: 'send', data: '\x05' });
  });

  test('Cmd+Backspace deletes to line start', () => {
    expect(decideTerminalKey(key({ key: 'Backspace', metaKey: true }), mac)).toEqual({ action: 'send', data: '\x15' });
  });

  test('Option+Left / Option+Right move by word', () => {
    expect(decideTerminalKey(key({ key: 'ArrowLeft', altKey: true }), mac)).toEqual({ action: 'send', data: '\x1bb' });
    expect(decideTerminalKey(key({ key: 'ArrowRight', altKey: true }), mac)).toEqual({ action: 'send', data: '\x1bf' });
  });

  test('Shift+Enter inserts a newline in agent TUIs', () => {
    expect(decideTerminalKey(key({ key: 'Enter', shiftKey: true }), mac)).toEqual({ action: 'send', data: '\x1b\r' });
  });

  test('Cmd chords go to the app: copy, paste, tab switching', () => {
    for (const code of ['KeyC', 'KeyV', 'Digit1', 'KeyT', 'KeyW']) {
      expect(decideTerminalKey(key({ key: 'x', code, metaKey: true }), mac), code).toEqual({ action: 'bubble' });
    }
  });

  test('Cmd+A selects everything in the terminal', () => {
    expect(decideTerminalKey(key({ key: 'a', code: 'KeyA', metaKey: true }), mac)).toEqual({ action: 'select-all' });
  });

  test('plain typing and Ctrl+C belong to the shell', () => {
    expect(decideTerminalKey(key({ key: 'a', code: 'KeyA' }), mac)).toEqual({ action: 'xterm' });
    expect(decideTerminalKey(key({ key: 'c', code: 'KeyC', ctrlKey: true }), mac)).toEqual({ action: 'xterm' });
  });
});

describe('decideTerminalKey elsewhere', () => {
  const linux = { isMac: false, hasSelection: false };

  test('Ctrl+Shift+C / Ctrl+Shift+V are copy and paste', () => {
    expect(decideTerminalKey(key({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }), linux)).toEqual({ action: 'bubble' });
    expect(decideTerminalKey(key({ key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true }), linux)).toEqual({ action: 'bubble' });
  });

  test('Ctrl+C stays SIGINT', () => {
    expect(decideTerminalKey(key({ key: 'c', code: 'KeyC', ctrlKey: true }), linux)).toEqual({ action: 'xterm' });
  });
});
