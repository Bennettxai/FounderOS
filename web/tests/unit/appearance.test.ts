import { readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, STORAGE_KEY, htmlAttributes, resolve, type SystemSignals } from '@/lib/appearance-model';
import { parseMirror, readCookieMirror, syncAppearanceMirror, toFosGround, toLibraryGround } from '@/app/appearance';

// a string path: under happy-dom, `URL` is the DOM one, which node:fs rejects
const html = readFileSync(resolvePath(dirname(fileURLToPath(import.meta.url)), '../../index.html'), 'utf8');
const initScript = html.match(/<script id="fos-appearance-init">([\s\S]*?)<\/script>/)?.[1];
const ATTRS = ['data-ground', 'data-mode', 'data-accent', 'data-transparency', 'data-motion'] as const;

function setSystem(sys: SystemSignals) {
  const on = new Set<string>();
  if (sys.prefersLight) on.add('(prefers-color-scheme: light)');
  if (sys.reducedTransparency) on.add('(prefers-reduced-transparency: reduce)');
  if (sys.reducedMotion) on.add('(prefers-reduced-motion: reduce)');
  window.matchMedia = ((q: string) => ({ matches: on.has(q), media: q }) as MediaQueryList) as typeof window.matchMedia;
}

function setCookie(value: unknown) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  document.cookie = `${STORAGE_KEY}=${encodeURIComponent(raw)}; path=/`;
}

function runInit(): Record<string, string | null> {
  new Function(initScript!)();
  const h = document.documentElement;
  return Object.fromEntries([...ATTRS.map((a) => [a, h.getAttribute(a)]), ['dark', String(h.classList.contains('dark'))]]);
}

function reset() {
  const h = document.documentElement;
  ATTRS.forEach((a) => h.removeAttribute(a));
  h.removeAttribute('data-shell');
  delete (window as { fos?: unknown }).fos;
  h.classList.remove('dark');
  document.cookie = `${STORAGE_KEY}=; path=/; max-age=0`;
  localStorage.clear();
}

const DARK: SystemSignals = { prefersLight: false, reducedTransparency: false, reducedMotion: false };
const LIGHT: SystemSignals = { ...DARK, prefersLight: true };

describe('pre-paint appearance script (index.html)', () => {
  beforeEach(reset);
  afterEach(reset);

  it('exists and is the first script in <head>, ahead of any stylesheet', () => {
    expect(initScript).toBeTruthy();
    const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
    expect(head.indexOf('<script')).toBe(head.indexOf('<script id="fos-appearance-init">'));
    expect(head.search(/<link[^>]+stylesheet/)).toBe(-1);
  });

  it('with nothing stored, follows the OS: grey on dark, white on light, ice accent', () => {
    setSystem(DARK);
    expect(runInit()).toMatchObject({ 'data-ground': 'grey', 'data-mode': 'dark', 'data-accent': 'ice', dark: 'true' });
    reset();
    setSystem(LIGHT);
    expect(runInit()).toMatchObject({ 'data-ground': 'white', 'data-mode': 'light', dark: 'false' });
  });

  it('maps the FounderOS ground `system` to the library `auto`', () => {
    setSystem(LIGHT);
    setCookie({ ground: 'system', accent: 'mint' });
    expect(runInit()).toMatchObject({ 'data-ground': 'white', 'data-mode': 'light', 'data-accent': 'mint' });
  });

  it('applies a stored ground and accent from the cookie mirror', () => {
    setSystem(LIGHT);
    setCookie({ ground: 'dots', accent: 'ember' });
    expect(runInit()).toMatchObject({ 'data-ground': 'dots', 'data-mode': 'dark', 'data-accent': 'ember', dark: 'true' });
  });

  it('prefers the cookie over localStorage, and falls back to localStorage without one', () => {
    setSystem(DARK);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ground: 'black' }));
    setCookie({ ground: 'white' });
    expect(runInit()['data-ground']).toBe('white');
    document.cookie = `${STORAGE_KEY}=; path=/; max-age=0`;
    expect(runInit()['data-ground']).toBe('black');
  });

  it('ignores unknown values and broken JSON', () => {
    setSystem(DARK);
    setCookie({ ground: 'purple', accent: 'pink', motion: 'fast' });
    expect(runInit()).toMatchObject({ 'data-ground': 'grey', 'data-accent': 'ice', 'data-motion': 'full' });
    reset();
    setCookie('{not json');
    expect(runInit()['data-ground']).toBe('grey');
  });

  // W02-06: the page knows it's in the Mac shell before first paint.
  it('sets data-shell="desktop-darwin" from window.fos.platform, and nothing in a browser', () => {
    setSystem(DARK);
    runInit();
    expect(document.documentElement.hasAttribute('data-shell')).toBe(false);
    (window as { fos?: unknown }).fos = { platform: 'darwin' };
    runInit();
    expect(document.documentElement.getAttribute('data-shell')).toBe('desktop-darwin');
    reset();
    (window as { fos?: unknown }).fos = { apiUrl: 'http://127.0.0.1:8801' };
    runInit();
    expect(document.documentElement.hasAttribute('data-shell')).toBe(false);
    (window as { fos?: unknown }).fos = { platform: 'darwin" onload="x' };
    runInit();
    expect(document.documentElement.hasAttribute('data-shell')).toBe(false);
  });

  it('agrees with the library appearance model on every ground, accent and OS setting', () => {
    const grounds = ['white', 'grey', 'black', 'dots', 'system', 'auto', undefined];
    const accents = ['ice', 'lime', 'ember', 'mint', undefined];
    const systems: SystemSignals[] = [DARK, LIGHT, { prefersLight: true, reducedTransparency: true, reducedMotion: true }];
    for (const ground of grounds)
      for (const accent of accents)
        for (const sys of systems) {
          reset();
          setSystem(sys);
          const stored = { ground, accent };
          setCookie(stored);
          const expected = htmlAttributes(resolve(parseMirror(stored) ?? DEFAULT_PREFS, sys));
          const got = runInit();
          for (const a of ATTRS) expect(got[a], `${a} for ${JSON.stringify(stored)} ${JSON.stringify(sys)}`).toBe(expected[a]);
        }
  });
});

describe('appearance helpers', () => {
  beforeEach(reset);

  it('maps grounds both ways', () => {
    expect(toLibraryGround('system')).toBe('auto');
    expect(toLibraryGround('dots')).toBe('dots');
    expect(toFosGround('auto')).toBe('system');
    expect(toFosGround('white')).toBe('white');
  });

  it('reads the cookie mirror in either shape', () => {
    expect(readCookieMirror(`a=1; ${STORAGE_KEY}=${encodeURIComponent('{"ground":"system","accent":"lime"}')}`)).toMatchObject({
      ground: 'auto',
      accent: 'lime',
    });
    expect(readCookieMirror('a=1')).toBeNull();
    expect(readCookieMirror(`${STORAGE_KEY}=%7Bbad`)).toBeNull();
  });

  it('copies the cookie mirror into localStorage so the library provider starts from it', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ground: 'black' }));
    setCookie({ ground: 'system', accent: 'ember' });
    syncAppearanceMirror();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({ ground: 'auto', accent: 'ember' });
  });

  it('leaves localStorage alone without a cookie', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ground: 'black' }));
    syncAppearanceMirror();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({ ground: 'black' });
  });
});
