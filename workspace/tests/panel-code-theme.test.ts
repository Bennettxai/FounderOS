import { describe, expect, test } from 'vitest';
import {
  CODE_THEME_NAME,
  CODE_VIEWER_STYLE,
  DIFF_UNSAFE_CSS,
  EMBER_EDITOR,
  EMBER_TEXTMATE_THEME,
  EMBER_TOKEN_COLORS,
  FILE_UNSAFE_CSS,
} from '../src/renderer/terminal/panel/code-theme';
import { TERMINAL_THEME } from '../src/renderer/terminal/theme';

const COLOUR = /^(#[0-9a-f]{6}([0-9a-f]{2})?|rgba?\([\d\s.,]+\))$/i;

describe('the code theme: one dark theme, the same ember colours as the terminal', () => {
  test('a diff or a file sits on the same background and text colour as a terminal pane', () => {
    expect(EMBER_EDITOR.background).toBe(TERMINAL_THEME.background);
    expect(EMBER_EDITOR.foreground).toBe(TERMINAL_THEME.foreground);
  });

  test('the theme handed to the viewer is dark, named, and has its two base colours', () => {
    expect(EMBER_TEXTMATE_THEME).toMatchObject({ name: CODE_THEME_NAME, type: 'dark', fg: EMBER_EDITOR.foreground, bg: EMBER_EDITOR.background });
    // The first setting is the default colour; the rest are the scopes.
    expect(EMBER_TEXTMATE_THEME.settings).toHaveLength(EMBER_TOKEN_COLORS.length + 1);
  });

  test('every colour is written out as a colour', () => {
    for (const value of Object.values(EMBER_EDITOR)) expect(value).toMatch(COLOUR);
    for (const value of Object.values(EMBER_TEXTMATE_THEME.colors)) expect(value).toMatch(COLOUR);
    for (const rule of EMBER_TOKEN_COLORS) {
      expect(rule.scope.length).toBeGreaterThan(0);
      // A rule sets a colour, a font style (bold and italic text keep their colour), or both.
      if (rule.settings.foreground === undefined) expect(rule.settings.fontStyle).toMatch(/^(bold|italic|underline)$/);
      else expect(rule.settings.foreground).toMatch(COLOUR);
    }
  });

  test('no scope is coloured twice', () => {
    const scopes = EMBER_TOKEN_COLORS.flatMap((rule) => rule.scope);
    expect(new Set(scopes).size).toBe(scopes.length);
  });
});

describe('what is handed to the viewer as style', () => {
  test('the custom properties are the viewer’s own', () => {
    const custom = Object.keys(CODE_VIEWER_STYLE).filter((key) => key.startsWith('--'));
    expect(custom.length).toBeGreaterThan(5);
    for (const key of custom) expect(key).toMatch(/^--diffs-[a-z-]+$/);
  });

  // The renderer's Content-Security-Policy lets a stylesheet load nothing from
  // elsewhere; CSS that tried would fail without a word.
  test.each([
    ['a file pane', FILE_UNSAFE_CSS],
    ['a diff pane', DIFF_UNSAFE_CSS],
  ])('the CSS injected into %s fetches nothing', (_name, css) => {
    expect(css.trim().length).toBeGreaterThan(0);
    expect(css).not.toMatch(/@import|url\(|https?:|@font-face/i);
  });

  test('the diff pane’s CSS is the file pane’s plus the file header', () => {
    expect(DIFF_UNSAFE_CSS.startsWith(FILE_UNSAFE_CSS)).toBe(true);
    expect(DIFF_UNSAFE_CSS).toContain('[data-diffs-header=');
    expect(FILE_UNSAFE_CSS).not.toContain('[data-diffs-header');
  });
});
