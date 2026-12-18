import { describe, expect, test } from 'vitest';
import { MAIN_WINDOW, mainWindowOptions, secureWebPreferences } from '../src/main/window-options';

describe('secureWebPreferences', () => {
  const prefs = secureWebPreferences('/app/.vite/build/preload.js');

  test('isolated, sandboxed, no Node anywhere in the page', () => {
    expect(prefs).toMatchObject({
      preload: '/app/.vite/build/preload.js',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
    });
  });

  test('allows <webview> for the APPS tab (every attach is checked in main)', () => {
    expect(prefs.webviewTag).toBe(true);
  });
});

describe('mainWindowOptions', () => {
  test('starts hidden at the default size', () => {
    const o = mainWindowOptions({ platform: 'darwin', preload: '/p.js', smoke: false });
    expect(o.show).toBe(false);
    expect(o.width).toBe(MAIN_WINDOW.width);
    expect(o.minWidth).toBe(MAIN_WINDOW.minWidth);
  });

  test('on macOS the window is see-through: the desktop behind it shows, blurred, also while the app is in the background', () => {
    const o = mainWindowOptions({ platform: 'darwin', preload: '/p.js', smoke: false });
    expect(o.vibrancy).toBe('under-window');
    expect(o.visualEffectState).toBe('active');
    // Fully clear, so the page decides how much of the desktop comes through (--app-veil in glass.css).
    expect(o.backgroundColor).toBe('#00000000');
  });

  test('elsewhere the window is solid, on the glass kit\'s black ground', () => {
    const o = mainWindowOptions({ platform: 'linux', preload: '/p.js', smoke: false });
    expect(o.backgroundColor).toBe('#030304');
    expect('vibrancy' in o).toBe(false);
    expect('visualEffectState' in o).toBe(false);
  });

  test('on macOS the tab bar shares the title bar', () => {
    const o = mainWindowOptions({ platform: 'darwin', preload: '/p.js', smoke: false });
    expect(o.titleBarStyle).toBe('hiddenInset');
    expect(o.trafficLightPosition).toBeDefined();
    expect(mainWindowOptions({ platform: 'linux', preload: '/p.js', smoke: false }).titleBarStyle).toBe('default');
  });

  test('reopens at remembered bounds when given them, with the same minimum size', () => {
    const bounds = { x: 120, y: 90, width: 1600, height: 1000 };
    const o = mainWindowOptions({ platform: 'darwin', preload: '/p.js', smoke: false, bounds });
    expect(o).toMatchObject(bounds);
    expect(o.minWidth).toBe(MAIN_WINDOW.minWidth);
    expect(o.minHeight).toBe(MAIN_WINDOW.minHeight);
    expect(mainWindowOptions({ platform: 'darwin', preload: '/p.js', smoke: false, bounds: null }).width).toBe(MAIN_WINDOW.width);
  });

  test('a smoke run can never take focus', () => {
    expect(mainWindowOptions({ platform: 'darwin', preload: '/p.js', smoke: true }).focusable).toBe(false);
    expect(mainWindowOptions({ platform: 'darwin', preload: '/p.js', smoke: false }).focusable).toBe(true);
  });
});
