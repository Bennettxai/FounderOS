import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ALL_APPS } from '../src/shared/apps';
import {
  HIDE_OS_SIDEBAR_CSS,
  KEEPS_OS_MARK_ROUTE,
  keepsOsMark,
  OS_MARK_LIGHT_THEMES,
  OS_MARK_SELECTOR,
  OS_SIDEBAR_SELECTOR,
  OS_SIDEBAR_WIDTH_VAR,
  osMarkCss,
} from '../src/shared/guest-chrome';

describe('hiding FounderOS\'s own sidebar inside APPS', () => {
  test('the CSS removes the sidebar and gives its width back to the page', () => {
    expect(HIDE_OS_SIDEBAR_CSS).toContain(`${OS_SIDEBAR_SELECTOR} { display: none !important; }`);
    expect(HIDE_OS_SIDEBAR_CSS).toContain(`:root { ${OS_SIDEBAR_WIDTH_VAR}: 0px !important; }`);
  });

  test('the collapsed page sidebar cannot leave a drag handle over the embedded page', () => {
    expect(HIDE_OS_SIDEBAR_CSS).toContain('[aria-label="Reveal sidebar"] { display: none !important; }');
  });

  test('it is plain CSS: nothing that loads or runs anything', () => {
    expect(HIDE_OS_SIDEBAR_CSS).not.toMatch(/url\(|@import|expression|javascript:/i);
  });

  // Drift guards: the selector and the variable belong to the root app. The
  // desktop package cannot import it, so it reads the files as text.
  const root = join(__dirname, '..', '..');
  const sidebar = join(root, 'components', 'Sidebar.tsx');
  const layout = join(root, 'app', 'layout.tsx');

  test.skipIf(!existsSync(sidebar))('the root sidebar is still the <aside> the selector names', () => {
    const src = readFileSync(sidebar, 'utf8');
    const aside = src.match(/<aside\s+className=\{`([^`$]*)/);
    expect(aside, 'no <aside className={`...`}> in components/Sidebar.tsx').not.toBeNull();
    const classes = aside![1]!.trim().split(/\s+/);
    const wanted = OS_SIDEBAR_SELECTOR.replace(/^aside/, '').split('.').filter(Boolean);
    expect(wanted.length).toBeGreaterThan(0);
    for (const c of wanted) expect(classes, `the sidebar <aside> lost the class ${c}`).toContain(c);
    expect(src).toContain(`setProperty('${OS_SIDEBAR_WIDTH_VAR}'`);
  });

  test.skipIf(!existsSync(layout))('the root page shell still takes its left margin from the variable', () => {
    expect(readFileSync(layout, 'utf8')).toContain(`var(${OS_SIDEBAR_WIDTH_VAR}`);
  });
});

describe('the FounderOS mark in place of FounderOS\'s old emblem', () => {
  const MARK = 'data:image/png;base64,iVBORw0KGgo=';
  const root = join(__dirname, '..', '..');

  test('the CSS draws the given picture in the emblem\'s place', () => {
    expect(osMarkCss(MARK)).toContain(`${OS_MARK_SELECTOR} { content: url("${MARK}") !important; }`);
  });

  test('the mark is white, so the light themes turn it dark', () => {
    for (const theme of OS_MARK_LIGHT_THEMES) {
      expect(osMarkCss(MARK)).toContain(`html[data-theme='${theme}'] ${OS_MARK_SELECTOR}`);
    }
    expect(osMarkCss(MARK)).toContain('filter: invert(1) !important;');
  });

  test('only an inline PNG goes into the page: nothing fetched, nothing that could end the rule', () => {
    expect(() => osMarkCss('https://example.com/mark.png')).toThrow();
    expect(() => osMarkCss('data:image/png;base64,AAAA"); } body { display: none; } x { y: url("')).toThrow();
    expect(() => osMarkCss('data:image/svg+xml;base64,AAAA')).toThrow();
  });

  test('the Optimal Engine keeps its own look; every other page gets the mark', () => {
    expect(ALL_APPS.find((a) => a.route === KEEPS_OS_MARK_ROUTE)?.label).toBe('Optimal Engine');
    expect(keepsOsMark(KEEPS_OS_MARK_ROUTE)).toBe(true);
    for (const { route } of ALL_APPS) if (route !== KEEPS_OS_MARK_ROUTE) expect(keepsOsMark(route), route).toBe(false);
    expect(keepsOsMark(null)).toBe(false);
  });

  // Drift guards: the picture and the theme names belong to the root app.
  const osMark = join(root, 'components', 'OsMark.tsx');
  const theme = join(root, 'lib', 'theme.ts');

  test.skipIf(!existsSync(osMark))('the root emblem is still the <img> the selector names', () => {
    const src = readFileSync(osMark, 'utf8').match(/<img[^>]*?src="([^"]+)"/s)?.[1];
    expect(src, 'no <img src="..."> in components/OsMark.tsx').toBeTruthy();
    expect(OS_MARK_SELECTOR).toBe(`img[src$="${src}"]`);
  });

  test.skipIf(!existsSync(theme))('the light themes are still called that', () => {
    const themes = readFileSync(theme, 'utf8').match(/export const THEMES = \[([^\]]*)\]/)?.[1] ?? '';
    for (const name of OS_MARK_LIGHT_THEMES) expect(themes).toContain(`'${name}'`);
  });
});
