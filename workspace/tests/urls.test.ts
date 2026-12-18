import { describe, expect, test } from 'vitest';
import {
  DEFAULT_FOUNDEROS_URL,
  appUrl,
  guestNavigation,
  isSafeExternalUrl,
  isTrustedRendererUrl,
  resolveBaseUrl,
} from '../src/shared/urls';

describe('resolveBaseUrl', () => {
  test('defaults to the mini over Tailscale HTTPS', () => {
    const r = resolveBaseUrl({});
    expect(DEFAULT_FOUNDEROS_URL).toBe('http://127.0.0.1:4100');
    expect(r).toEqual({
      url: DEFAULT_FOUNDEROS_URL,
      origin: DEFAULT_FOUNDEROS_URL,
      source: 'default',
      warning: null,
    });
  });

  test('FOUNDEROS_URL overrides it and loses its trailing slash', () => {
    const r = resolveBaseUrl({ FOUNDEROS_URL: '  http://localhost:4100/  ' });
    expect(r.url).toBe('http://localhost:4100');
    expect(r.origin).toBe('http://localhost:4100');
    expect(r.source).toBe('env');
    expect(r.warning).toBeNull();
  });

  test('a path prefix survives, without the trailing slash', () => {
    expect(resolveBaseUrl({ FOUNDEROS_URL: 'https://example.test/os/' }).url).toBe('https://example.test/os');
  });

  test('an empty value means the default', () => {
    expect(resolveBaseUrl({ FOUNDEROS_URL: '   ' }).source).toBe('default');
  });

  test.each([
    ['not a url'],
    ['ftp://example.test'],
    ['file:///etc/passwd'],
    ['javascript:alert(1)'],
    ['https://user:pw@example.test'],
    ['https://example.test/?q=1'],
    ['https://example.test/#x'],
  ])('rejects %s and falls back to the mini with a warning', (value) => {
    const r = resolveBaseUrl({ FOUNDEROS_URL: value });
    expect(r.url).toBe(DEFAULT_FOUNDEROS_URL);
    expect(r.source).toBe('default');
    expect(r.warning).toContain('FOUNDEROS_URL');
  });
});

describe('appUrl', () => {
  test('joins a route onto the base', () => {
    expect(appUrl('https://mini.test:8443', '/finances')).toBe('https://mini.test:8443/finances');
    expect(appUrl('https://mini.test:8443', '/')).toBe('https://mini.test:8443/');
    expect(appUrl('https://example.test/os', '/crm')).toBe('https://example.test/os/crm');
  });

  test('refuses a route that is not an absolute path', () => {
    expect(() => appUrl('https://mini.test', 'finances')).toThrow();
    expect(() => appUrl('https://mini.test', '//evil.test/x')).toThrow();
    expect(() => appUrl('https://mini.test', 'https://evil.test')).toThrow();
  });
});

describe('isSafeExternalUrl', () => {
  test.each(['https://stripe.com/x', 'http://localhost:3000', 'mailto:founderos@example.test'])('allows %s', (u) => {
    expect(isSafeExternalUrl(u)).toBe(true);
  });

  test.each(['file:///etc/hosts', 'javascript:alert(1)', 'data:text/html,hi', 'smb://share', 'not a url', ''])(
    'refuses %s',
    (u) => {
      expect(isSafeExternalUrl(u)).toBe(false);
    },
  );
});

describe('guestNavigation (what an embedded FounderOS page may do)', () => {
  const base = 'https://mini.test:8443';

  test('stays in the app on the same origin', () => {
    expect(guestNavigation('https://mini.test:8443/comms?x=1', base)).toBe('allow');
  });

  test('leaves for the default browser on another http(s) origin', () => {
    expect(guestNavigation('https://stripe.com/dashboard', base)).toBe('external');
    expect(guestNavigation('http://mini.test:8443/finances', base)).toBe('external');
    expect(guestNavigation('mailto:x@example.test', base)).toBe('external');
  });

  test('blocks everything else', () => {
    expect(guestNavigation('file:///etc/hosts', base)).toBe('block');
    expect(guestNavigation('javascript:alert(1)', base)).toBe('block');
    expect(guestNavigation('garbage', base)).toBe('block');
  });

  test('keeps a path-prefixed base inside its prefix', () => {
    expect(guestNavigation('https://example.test/os/crm', 'https://example.test/os')).toBe('allow');
    expect(guestNavigation('https://example.test/other', 'https://example.test/os')).toBe('external');
  });
});

describe('isTrustedRendererUrl (who may call the preload API)', () => {
  const rendererFile = '/Applications/FounderOS.app/Contents/Resources/app/.vite/renderer/main_window/index.html';

  test('trusts the dev server origin in dev', () => {
    expect(isTrustedRendererUrl('http://localhost:5173/', { devServerUrl: 'http://localhost:5173', rendererFile })).toBe(
      true,
    );
    expect(isTrustedRendererUrl('http://localhost:5174/', { devServerUrl: 'http://localhost:5173', rendererFile })).toBe(
      false,
    );
  });

  test('trusts exactly the built index.html from disk', () => {
    expect(isTrustedRendererUrl(`file://${rendererFile}`, { devServerUrl: null, rendererFile })).toBe(true);
    expect(isTrustedRendererUrl(`file://${rendererFile}#x`, { devServerUrl: null, rendererFile })).toBe(true);
    expect(isTrustedRendererUrl('file:///tmp/evil.html', { devServerUrl: null, rendererFile })).toBe(false);
  });

  test('never trusts the backend or anything remote', () => {
    expect(isTrustedRendererUrl('https://mini.test:8443/', { devServerUrl: null, rendererFile })).toBe(false);
    expect(isTrustedRendererUrl('', { devServerUrl: 'http://localhost:5173', rendererFile })).toBe(false);
  });
});
