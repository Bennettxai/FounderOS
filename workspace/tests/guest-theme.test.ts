import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { followGuestTheme, guestThemeCss } from '../src/renderer/apps/guest-theme';
import { appearance, appearanceTokens } from '../src/renderer/shell/appearance';
import { PageBody } from '../src/renderer/space/tiles/PageBody';
import { HIDE_OS_SIDEBAR_CSS } from '../src/shared/guest-chrome';

vi.mock('../src/renderer/apps/guest-mark', () => ({ markSwap: vi.fn() }));

test('canvas app cards leave the desktop backdrop visible', () => {
  const markup = renderToStaticMarkup(createElement(PageBody, { base: 'https://mini.test', route: '/brain', reloadSeq: 0 }));
  expect(markup).toContain('data-page-route="/brain"');
  expect(markup).not.toContain('bg-g-bg');
});

const toggle = join(__dirname, '..', '..', 'components', 'ThemeToggle.tsx');
test.skipIf(!existsSync(toggle))('hides the web picker only in the embedded document', () => {
  const label = 'aria-label="Choose a theme"';
  expect(readFileSync(toggle, 'utf8')).toContain(label);
  expect(guestThemeCss(appearanceTokens())).toContain(`button[${label}] { display: none !important; }`);
});

const globals = join(__dirname, '..', '..', 'app', 'globals.css');
test('Social tiles and newsletter panels use the dashboard glass without trapping fixed descendants', () => {
  const css = guestThemeCss(appearanceTokens());
  const tiles = css.match(/[^{}]*\.rise\.bg-os-surface[^{}]*\{([^{}]+)\}/)?.[1] ?? '';
  expect(tiles).toMatch(/background-color: var\(--[\w-]+\) !important/);
  expect(tiles).toContain('var(--fos-face)');
  expect(tiles).not.toContain('backdrop-filter');
  expect(css).toMatch(/\.rise-card [^{]*\.bg-os-bg[^{]*\{[^}]*var\(--fos-well\)/);
  expect(css).toMatch(/--fos-face:\s*inset /);
  expect(css).toMatch(/--insight-base: [^;]*transparent/);
  expect(css.split('@media (prefers-reduced-transparency: reduce)')[1]).toMatch(/--insight-base: #[\da-f]{6}/);
});

test('the embedded command palette frosts the page and retains a visible selected row', () => {
  const css = guestThemeCss(appearanceTokens());
  expect(css).toMatch(/\.rounded-tile\[data-spot\]\s*\{[^}]*backdrop-filter:\s*blur\(/);
  expect(css).toMatch(/\.rounded-tile\[data-spot\] [^{]*\.bg-os-surface2[^{]*\{[^}]*var\(--[\w-]+\)/);
  expect(css.split('@media (prefers-reduced-transparency: reduce)')[1]).toContain('backdrop-filter: none');
});

test('AdPilot lets the desktop through its solid background without recoloring the campaign charts', () => {
  const css = guestThemeCss(appearanceTokens());
  expect(css).toMatch(/\[data-adpilot\] > [^{}]*\[aria-hidden\]:first-child\s*\{[^}]*background: transparent !important/);
  expect(css).toMatch(/\[data-adpilot\] [^{}]*\.ap-panel[^{}]*\.ap-frost[^{}]*\.ap-chip[^{}]*\{[^}]*var\(--accent-soft\)[^}]*var\(--fos-float\)/);
});

test.skipIf(!existsSync(globals))('the saved web palette cannot leak into app or fullscreen graph colors', () => {
  const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]+)\}/g)];
  const web = rules(readFileSync(globals, 'utf8')).filter(([, selectors]) => selectors!.includes('[data-theme='));
  const desktop = rules(guestThemeCss(appearanceTokens()));
  for (const selector of [':root', '.gbrain-mono', '.os-glass', '.fos-glass']) {
    const embedded = desktop
      .filter(([, selectors]) => selectors!.split(',').some(s => s.trim() === selector))
      .map(([, , body]) => body).join('\n');
    const themed = web.filter(([, selectors]) => selectors!.includes(selector)).map(([, , body]) => body).join('\n');
    const names = new Set(themed.match(/--[\w-]+(?=:)/g));
    expect(names.size, selector).toBeGreaterThan(0);
    const missing = [...names].filter(name => !embedded.includes(name + ':'));
    expect(missing, selector).toEqual([]);
  }
});

test('Apps and Optimal Engine use desktop glass, including light mode and reduced transparency', () => {
  for (const shade of [0, 100]) {
    const tokens = appearanceTokens({ ...appearance.getState(), shade, transparency: 50 });
    const css = guestThemeCss(tokens);
    expect(css).toContain(HIDE_OS_SIDEBAR_CSS);
    expect(css).toContain('html, body { background: transparent !important; }');
    expect(css).toContain('.gbrain-mono');
    expect(css).toContain(`color-scheme: ${tokens.light ? 'light' : 'dark'} !important`);
    for (const value of [tokens.accent, tokens.ground, tokens.ink, tokens.muted, tokens.dim]) expect(css).toContain(value);
    expect(css).toContain('--fos-float:');
    expect(css).toContain('@media (prefers-reduced-transparency: reduce)');
    expect(css).toContain(`filter: ${tokens.light ? 'invert(1)' : 'none'} !important`);
    expect(css).not.toBe(guestThemeCss({ ...tokens, transparency: 0 }));
  }
});

test.each([[0, '#3a6fc4'], [100, '#9fc6ff']] as const)('dashboard blue follows contrast at shade %s, independently of the accent', (shade, blue) => {
  const css = guestThemeCss(appearanceTokens({ ...appearance.getState(), color: '#11cc66', shade }));
  expect(css).toContain(`--dashboard-blue: ${blue} !important`);
  for (const bar of ['hot', 's4']) expect(css).toContain(`--funnel-${bar}: var(--dashboard-blue) !important`);
});

test('only validated colors and numeric levels cross the webview boundary', () => {
  const tokens = { ...appearanceTokens(), photo: 'data:image/png;base64,PRIVATE', path: '/Users/private' };
  expect(guestThemeCss(tokens)).not.toMatch(/PRIVATE|data:|url\(|@import|javascript:|\/Users|localStorage/i);
  for (const field of ['accent', 'dashboardBlue', 'ground', 'ink', 'muted', 'dim', 'transparency', 'tint']) {
    expect(() => guestThemeCss({ ...tokens, [field]: '#ffffff; background: url(https://example.org)' })).toThrow();
  }
});

test('keeps a working theme through pending and failed edits, and ignores a late reply', async () => {
  const pending: Array<{ resolve(key: string): void; reject(): void }> = [];
  const removed: string[] = [];
  const theme = followGuestTheme({
    insertCSS: () => new Promise<string>((resolve, reject) => pending.push({ resolve, reject })),
    async removeInsertedCSS(key) { removed.push(key); },
  });
  try {
    const first = theme.apply();
    const failed = theme.apply();
    pending[0]!.resolve('initial');
    await first;
    pending[1]!.reject();
    await expect(failed).rejects.toBeUndefined();
    expect(removed).toEqual([]);
    const slow = theme.apply();
    const fast = theme.apply();
    pending[3]!.resolve('latest');
    await fast;
    pending[2]!.resolve('late');
    await slow;
    expect(removed).toEqual(['initial', 'late']);
  } finally {
    theme.dispose();
  }
});

test('keeps one theme per document through live edits, navigation and teardown', async () => {
  const original = appearance.getState();
  const sheets = new Map<string, string>();
  let next = 0;
  const theme = followGuestTheme({
    async insertCSS(css: string) { const key = String(++next); sheets.set(key, css); return key; },
    async removeInsertedCSS(key: string) { sheets.delete(key); },
  });
  try {
    appearance.setState({ shade: 0 });
    expect(next).toBe(0);
    await theme.apply();
    expect(sheets.get('1')).toContain('color-scheme: light');
    appearance.setState({ shade: 77 });
    appearance.setState({ shade: 100 });
    await Promise.resolve();
    expect([...sheets.values()]).toEqual([guestThemeCss(appearanceTokens())]);
    sheets.clear(); // A full navigation drops all sheets, even with no preference change.
    await theme.apply();
    expect([...sheets.values()]).toEqual([guestThemeCss(appearanceTokens())]);
  } finally {
    theme.dispose();
    const count = next;
    appearance.setState(original, true);
    expect(next).toBe(count);
  }
});
