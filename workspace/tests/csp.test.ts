import { describe, expect, test } from 'vitest';
import { RENDERER_CSP } from '../src/shared/csp';

const directive = (name: string) =>
  RENDERER_CSP.split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `));

describe('the built renderer CSP', () => {
  test('denies by default', () => expect(directive('default-src')).toBe("default-src 'none'"));

  test('runs only bundled scripts: no inline, no eval, no remote', () => {
    expect(directive('script-src')).toBe("script-src 'self'");
  });

  test('loads nothing remote: the backend is reached through the main process', () => {
    expect(RENDERER_CSP).not.toMatch(/https?:/);
    expect(directive('connect-src')).toBe("connect-src 'self'");
  });

  test('blocks plugins, base rewrites and form posts', () => {
    expect(directive('object-src')).toBe("object-src 'none'");
    expect(directive('base-uri')).toBe("base-uri 'none'");
    expect(directive('form-action')).toBe("form-action 'none'");
  });

  test('is safe to drop into an HTML attribute', () => {
    expect(RENDERER_CSP).not.toContain('"');
  });
});
