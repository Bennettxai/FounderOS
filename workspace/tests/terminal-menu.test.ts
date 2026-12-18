import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { WorkspaceEmptyState } from '../src/renderer/terminal/WorkspaceEmptyState';
import { PresetsBar } from '../src/renderer/terminal/PresetsBar';
import { DEFAULT_PRESETS, presetPrefs } from '../src/renderer/terminal/preset-prefs';
import { TERMINAL_PRESETS } from '../src/shared/presets';

describe('terminal menu', () => {
  afterEach(() => vi.restoreAllMocks());

  test('Settings and the quick preset editor are separate controls on the launcher', () => {
    const bar = renderToStaticMarkup(createElement(PresetsBar, { onOpen() {}, onSettings() {} }));
    expect(bar).toContain('data-preset-trigger');
    expect(bar).toContain('aria-label="Terminal presets"');
    expect(bar).toContain('data-terminal-settings');
    expect(bar).toContain('Settings</button>');
  });

  test('the saved bar respects hidden commands, order and icon-only labels on first render', () => {
    vi.spyOn(presetPrefs, 'getInitialState').mockReturnValue({
      ...DEFAULT_PRESETS, hidden: ['shell'], order: ['codex', 'shell', 'claude'], iconsOnly: true, target: 'split',
    });
    const html = renderToStaticMarkup(createElement(PresetsBar, { onOpen() {}, onSettings() {} }));
    expect([...html.matchAll(/data-preset="([^"]+)"/g)].map(m => m[1])).toEqual(['codex', 'claude']);
    expect(html).not.toMatch(/>(claude|codex)</);
    expect(html).toContain('aria-label="Claude"');
    expect(html).toContain('aria-label="Codex"');
    expect(html).toContain('aria-label="Terminal presets"');
  });

  test('hiding the entire bar removes the row from the layout', () => {
    vi.spyOn(presetPrefs, 'getInitialState').mockReturnValue({ ...DEFAULT_PRESETS, shown: false });
    expect(renderToStaticMarkup(createElement(PresetsBar, { onOpen() {}, onSettings() {} }))).toBe('');
  });

  test('the empty workspace can still launch every preset with the same provider icons', () => {
    vi.spyOn(presetPrefs, 'getInitialState').mockReturnValue({ ...DEFAULT_PRESETS, hidden: ['shell', 'claude', 'codex'] });
    const html = renderToStaticMarkup(createElement(WorkspaceEmptyState, { onOpen() {} }));
    expect(html).toContain('Open Terminal');
    expect(html).toContain('data-provider="claude"');
    expect(html).toContain('data-provider="codex"');
  });

  test('every preset keeps its accessible name even without a visible label', () => {
    const bar = renderToStaticMarkup(createElement(PresetsBar, { onOpen() {}, onSettings() {} }));
    const buttons = bar.match(/<button [^>]*data-preset="[^"]+"[^>]*>/g) ?? [];
    expect(bar.match(/<svg [^>]*data-provider=/g)).toHaveLength(2);
    expect(buttons).toHaveLength(TERMINAL_PRESETS.length);
    for (const [index, preset] of TERMINAL_PRESETS.entries()) {
      expect(buttons[index]).toContain('data-preset="' + preset.id + '"');
      expect(buttons[index]).toContain('aria-label="' + preset.label + '"');
    }
  });
});
