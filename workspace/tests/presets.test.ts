import { describe, expect, test } from 'vitest';
import { TERMINAL_PRESETS, presetLaunch } from '../src/shared/presets';

describe('terminal presets', () => {
  test('are Shell, Claude and Codex, in that order', () => {
    expect(TERMINAL_PRESETS.map((p) => [p.id, p.label, p.command])).toEqual([
      ['shell', 'Shell', null],
      ['claude', 'Claude', 'claude'],
      ['codex', 'Codex', 'codex'],
    ]);
  });

  test('Shell is the login shell', () => {
    expect(presetLaunch('shell', '/bin/zsh')).toEqual({ file: '/bin/zsh', args: ['-l'] });
  });

  test('Claude runs plain `claude` in a login shell, then drops back to a shell', () => {
    expect(presetLaunch('claude', '/bin/zsh')).toEqual({
      file: '/bin/zsh',
      args: ['-l', '-i', '-c', 'claude; exec "$SHELL" -l'],
    });
  });

  test('Codex runs plain `codex` the same way', () => {
    expect(presetLaunch('codex', '/opt/homebrew/bin/fish')).toEqual({
      file: '/opt/homebrew/bin/fish',
      args: ['-l', '-i', '-c', 'codex; exec "$SHELL" -l'],
    });
  });

  test('agent commands carry no flags at all', () => {
    for (const p of TERMINAL_PRESETS) {
      if (p.command !== null) expect(p.command).toMatch(/^[a-z]+$/);
    }
  });
});
