import { API_BASE_URL } from './config';

/**
 * CSRF for mutations, matching the upstream double-submit middleware
 * (desktop/backend-go/internal/middleware/csrf.go): the token lives in the
 * `csrf_token` cookie and goes back in `X-CSRF-Token`. When the cookie is not
 * readable from this page, the token from `GET /api/v1/auth/csrf` is cached.
 */
export const CSRF_HEADER = 'X-CSRF-Token';
export const CSRF_COOKIE = 'csrf_token';
export const CSRF_PATH = '/api/v1/auth/csrf';
export const MUTATING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let cached: string | null = null;
let inflight: Promise<string | null> | null = null;

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split(';')) {
    const s = part.trim();
    const eq = s.indexOf('=');
    if (eq > 0 && s.slice(0, eq) === name) return decodeURIComponent(s.slice(eq + 1)) || null;
  }
  return null;
}

export type CsrfOptions = { baseUrl?: string; fetch?: typeof fetch };

export async function getCsrfToken({ baseUrl = API_BASE_URL, fetch: f = globalThis.fetch }: CsrfOptions = {}): Promise<string | null> {
  const fromCookie = readCookie(CSRF_COOKIE);
  if (fromCookie) return fromCookie;
  if (cached) return cached;
  inflight ??= f(`${baseUrl}${CSRF_PATH}`, { method: 'GET', credentials: 'include' })
    .then(async (res) => {
      if (!res.ok) return null;
      const body: unknown = await res.json();
      const token = body && typeof body === 'object' ? (body as { csrf_token?: unknown }).csrf_token : undefined;
      cached = typeof token === 'string' && token ? token : null;
      return cached;
    })
    .catch(() => null)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Drop the cached token (after the server rejects it); the next mutation fetches a fresh one. */
export function clearCsrfToken(): void {
  cached = null;
}
