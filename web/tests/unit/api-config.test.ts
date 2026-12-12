import { describe, expect, it } from 'vitest';
import { resolveApiBaseUrl, sameOriginApi } from '@/api/config';

// X32: the packaged desktop app hands its runtime FOUNDEROS_API_URL to the
// renderer as window.fos.apiUrl; a browser build falls back to the build value.
describe('resolveApiBaseUrl', () => {
  it('takes the desktop shell URL first', () => {
    expect(resolveApiBaseUrl('https://api.example.test/', 'http://127.0.0.1:9999')).toBe('https://api.example.test');
  });

  it('falls back to the build value, then the dev-local default', () => {
    expect(resolveApiBaseUrl(undefined, 'http://127.0.0.1:9999/')).toBe('http://127.0.0.1:9999');
    expect(resolveApiBaseUrl(undefined, undefined)).toBe('http://127.0.0.1:8801');
  });

  it('ignores a bridged value that is not an http(s) URL', () => {
    expect(resolveApiBaseUrl('javascript:alert(1)', undefined)).toBe('http://127.0.0.1:8801');
    expect(resolveApiBaseUrl(42, undefined)).toBe('http://127.0.0.1:8801');
  });

  // W15-04 (D9): a page the Go server served names its own origin as the API.
  it('takes the page origin when the Go server says the API is there, after the shell URL', () => {
    expect(resolveApiBaseUrl(undefined, 'http://127.0.0.1:8801', 'http://127.0.0.1:8898')).toBe('http://127.0.0.1:8898');
    expect(resolveApiBaseUrl('http://127.0.0.1:8899/', 'http://127.0.0.1:8801', 'http://127.0.0.1:8898')).toBe('http://127.0.0.1:8899');
    expect(resolveApiBaseUrl(undefined, 'http://127.0.0.1:9999', null)).toBe('http://127.0.0.1:9999');
    expect(resolveApiBaseUrl(undefined, undefined, 'app://localhost')).toBe('http://127.0.0.1:8801');
  });
});

describe('sameOriginApi', () => {
  const doc = (content: string | null) => ({
    querySelector: (s: string) => (s === 'meta[name="fos-api"]' && content !== null ? { getAttribute: () => content } : null),
  });
  it('reads webserve\'s meta', () => {
    expect(sameOriginApi(doc('same-origin'), 'http://127.0.0.1:8898')).toBe('http://127.0.0.1:8898');
    expect(sameOriginApi(doc(null), 'http://127.0.0.1:8898')).toBeNull();
    expect(sameOriginApi(doc('elsewhere'), 'http://127.0.0.1:8898')).toBeNull();
    expect(sameOriginApi(undefined, 'http://127.0.0.1:8898')).toBeNull();
  });
});
