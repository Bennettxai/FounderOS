import type { ITerminalOptions, ITheme } from '@xterm/xterm';
import { createStore } from 'zustand/vanilla';
import { appearanceTokens, isLight, terminalBackdrop } from '../shell/appearance';
import { browserStorage, type PrefsStorage } from './panel/panel-prefs';

/**
 * The terminal's colors: Paradev's default dark theme ("ember"), so a
 * terminal sits in its Paradev pane without a seam. The values are the
 * `terminal` block of Paradev's packages/shared/src/themes/built-in/ember.ts
 * (MIT, see THIRD_PARTY_NOTICES.md). The background is the same #151110 as
 * the `--background` token in ../paradev/paradev.css.
 */
export const TERMINAL_THEME: ITheme = {
  background: '#151110',
  foreground: '#eae8e6',
  cursor: '#e07850',
  cursorAccent: '#151110',
  selectionBackground: 'rgba(224, 120, 80, 0.25)',
  black: '#151110',
  red: '#dc6b6b',
  green: '#7ec699',
  yellow: '#e5c07b',
  blue: '#61afef',
  magenta: '#c678dd',
  cyan: '#56b6c2',
  white: '#eae8e6',
  brightBlack: '#5c5856',
  brightRed: '#e88888',
  brightGreen: '#98d1a8',
  brightYellow: '#ecd08f',
  brightBlue: '#7ec0f5',
  brightMagenta: '#d494e6',
  brightCyan: '#73c7d3',
  brightWhite: '#ffffff',
};

const LIGHT_THEME: ITheme = {
  background: '#f7f8fa',
  foreground: '#16181c',
  cursor: '#294f91',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(58, 111, 196, 0.25)',
  black: '#111113',
  red: '#ac2a2f',
  green: '#12602d',
  yellow: '#814600',
  blue: '#214f96',
  magenta: '#803788',
  cyan: '#036069',
  white: '#e8e8eb',
  brightBlack: '#515867',
  brightRed: '#c22a30',
  brightGreen: '#16703c',
  brightYellow: '#925100',
  brightBlue: '#265fb2',
  brightMagenta: '#933a98',
  brightCyan: '#006b76',
  brightWhite: '#ffffff',
};

export function terminalTheme(shade: number, transparency = 0, color?: string): ITheme {
  const palette = isLight(shade) ? LIGHT_THEME : TERMINAL_THEME;
  const theme = transparency ? { ...palette, background: terminalBackdrop(shade, transparency, color) } : palette;
  if (!color) return theme;
  const { accent } = appearanceTokens({ shade, transparency, color });
  return { ...theme, cursor: accent, selectionBackground: accent + '40' };
}

type Display = Required<Pick<ITerminalOptions, 'fontSize' | 'cursorBlink' | 'cursorStyle'>>;
export const DEFAULT_DISPLAY: Display = { fontSize: 13, cursorBlink: true, cursorStyle: 'block' };
export const MIN_FONT = 9;
export const MAX_FONT = 32;

export const TERMINAL_OPTIONS: ITerminalOptions = {
  ...DEFAULT_DISPLAY,
  fontFamily: "'JetBrains Mono', ui-monospace, Menlo, monospace",
  lineHeight: 1.2,
  minimumContrastRatio: 4.5,
  scrollback: 10_000,
  macOptionIsMeta: true,
  macOptionClickForcesSelection: true,
  theme: TERMINAL_THEME,
};

export function createTerminalDisplay(storage: PrefsStorage | null) {
  const key = 'founderos:terminal:display';
  const store = createStore<Display>(() => {
    try {
      const { fontSize, cursorStyle, cursorBlink } = JSON.parse(storage?.getItem(key) ?? '{}');
      return {
        fontSize: Number.isInteger(fontSize) && fontSize >= MIN_FONT && fontSize <= MAX_FONT ? fontSize : DEFAULT_DISPLAY.fontSize,
        cursorStyle: cursorStyle === 'bar' || cursorStyle === 'underline' ? cursorStyle : DEFAULT_DISPLAY.cursorStyle,
        cursorBlink: cursorBlink !== false,
      };
    } catch {
      return DEFAULT_DISPLAY;
    }
  });
  store.subscribe(display => {
    try { storage?.setItem(key, JSON.stringify(display)); }
    catch { /* The preference still applies to this window. */ }
  });
  return store;
}

export const terminalDisplay = createTerminalDisplay(browserStorage());
