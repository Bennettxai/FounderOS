/**
 * The FounderOS API (BusinessOS Go). Never the OptimalEngine URL (D5).
 *
 * In the desktop app the shell hands over its runtime FOUNDEROS_API_URL as
 * `window.fos.apiUrl` (desktop/src/preload), so a packaged build follows the
 * env it was started with. A page the Go server served (W15-04, D9) carries
 * `<meta name="fos-api" content="same-origin">`, so its API is its own
 * origin, whatever the build was made with. Otherwise a browser build uses
 * VITE_FOS_API_URL, then the dev-local default.
 */
export function resolveApiBaseUrl(bridged: unknown, built: string | undefined, sameOrigin?: string | null): string {
  const http = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\//.test(v);
  const raw = http(bridged) ? bridged : http(sameOrigin) ? sameOrigin : built || 'http://127.0.0.1:8801';
  return raw.replace(/\/+$/, '');
}

/** The page's origin when the server that sent it says the API is there too (webserve's meta). */
export function sameOriginApi(doc: { querySelector(s: string): { getAttribute(n: string): string | null } | null } | undefined, origin: string | undefined): string | null {
  if (!doc || !origin) return null;
  return doc.querySelector('meta[name="fos-api"]')?.getAttribute('content') === 'same-origin' ? origin : null;
}

export const API_BASE_URL: string = resolveApiBaseUrl(
  (globalThis as { fos?: { apiUrl?: unknown } }).fos?.apiUrl,
  import.meta.env.VITE_FOS_API_URL,
  sameOriginApi(globalThis.document, globalThis.location?.origin),
);

/** `${base}${path}?query`, skipping empty query values. */
export function apiUrl(path: string, query: Record<string, string | null | undefined> = {}, base: string = API_BASE_URL): string {
  const url = new URL(path.startsWith('/') ? path : `/${path}`, `${base}/`);
  for (const [k, v] of Object.entries(query)) if (v) url.searchParams.set(k, v);
  return url.toString();
}
