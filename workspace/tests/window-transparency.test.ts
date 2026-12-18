import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { applyTransparency, readTransparency, ThemeSettings, WindowTransparency } from '../src/renderer/shell/WindowTransparency';

afterEach(() => { vi.unstubAllGlobals(); });

test('theme controls pair a light-to-dark scale with the existing transparency range and individual resets', () => {
  const html = renderToStaticMarkup(createElement(ThemeSettings));
  expect(html.match(/type="range"/g)).toHaveLength(2);
  expect(html).toContain('id="window-transparency"');
  expect(html).toContain('for="window-shade"');
  const shade = html.match(/<input [^>]*id="window-shade"[^>]*>/)?.[0];
  for (const attr of ['min="0"', 'max="100"', 'step="1"', 'value="100"', 'aria-valuetext="Dark"']) expect(shade).toContain(attr);
  expect(html).toContain('Light');
  expect(html).toContain('data-theme-preview');
  expect(html).toContain('aria-label="Reset shade"');
  expect(html).toContain('aria-label="Reset transparency"');
});

test('one theme panel exposes the local picture picker and a color override beside both sliders', () => {
  const html = renderToStaticMarkup(createElement(ThemeSettings));
  expect(html).toContain('FounderOS');
  expect(html).toContain('data-theme-reset');
  expect(html).toMatch(/<input [^>]*type="file"[^>]*accept="image\/jpeg,image\/png,image\/webp,image\/avif"/);
  expect(html).toContain('type="color"');
  expect(html).toContain('aria-label="Glass color"');
  expect(html).toContain('value="#9fc6ff"');
});

test('a fresh renderer restores one backdrop and its controls from local preferences before painting', async () => {
  const src = 'data:image/jpeg;base64,/9j/AA==';
  const preferences = new Map([
    ['founderos.window.photo', JSON.stringify({ src, color: '#ff8044' })],
    ['founderos.window.color', '#10c8f0'],
    ['founderos.window.transparency', '60'],
    ['founderos.window.shade', '73'],
  ]);
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => preferences.get(key) ?? null } });
  vi.resetModules();
  const { WindowPhoto, ThemeSettings } = await import('../src/renderer/shell/WindowTransparency');
  const backdrop = renderToStaticMarkup(createElement(WindowPhoto));
  expect(backdrop).toContain('data-window-photo');
  expect(backdrop).toContain(src);
  const controls = renderToStaticMarkup(createElement(ThemeSettings));
  expect(controls).toContain('value="#10c8f0"');
  expect(controls).toContain('value="50"');
  expect(controls).toContain('value="73"');
  expect(controls).toContain('data-theme-auto');
  expect(controls).toContain('data-theme-remove');
  expect(controls).toContain('Use photo color');
  preferences.delete('founderos.window.color');
  vi.resetModules();
  const reloaded = await import('../src/renderer/shell/WindowTransparency');
  const automatic = renderToStaticMarkup(createElement(reloaded.ThemeSettings));
  expect(automatic).toContain('value="#ff8044"');
  expect(automatic).toContain('aria-label="Using photo color"');
  vi.resetModules();
});

test('starts at 20%, preserving the saved amount and clamping older preferences above 50%', () => {
  for (const bad of [null, '', '1.4', '-1', '61', '008', 'NaN', '99%']) expect(readTransparency(bad)).toBe(20);
  for (const n of [0, 5, 8, 22, 25, 26, 40, 41, 50]) expect(readTransparency(String(n))).toBe(n);
  for (const n of [51, 55, 60]) expect(readTransparency(String(n))).toBe(50);
  const html = renderToStaticMarkup(createElement(WindowTransparency));
  expect(html).toContain('Window transparency');
  expect(html).toContain('type="range"');
  expect(html).toContain('max="50"');
  expect(html).toContain('value="20"');
});

test('opaque mode restores the solid terminal surfaces as well as the window', () => {
  const root = { style: { setProperty: vi.fn() }, toggleAttribute: vi.fn() };
  vi.stubGlobal('document', { documentElement: root });
  applyTransparency(8);
  expect(root.style.setProperty).toHaveBeenLastCalledWith('--window-transparency', '8%');
  expect(root.toggleAttribute).toHaveBeenLastCalledWith('data-window-translucent', true);
  applyTransparency(0);
  expect(root.style.setProperty).toHaveBeenLastCalledWith('--window-transparency', '0%');
  expect(root.toggleAttribute).toHaveBeenLastCalledWith('data-window-translucent', false);
});
