/**
 * FounderOS patch (a), W13-22: one API base and one socket base.
 *
 * Upstream hardcoded the backend's absolute loopback HTTP and WebSocket URLs
 * (port 9190) in eight files, so the SPA only worked beside a backend on
 * that exact port. FounderOS serves
 * this SPA at /canopy/ from its own server and proxies /canopy/api/v1 and
 * /canopy/socket to the Canopy backend (after its own sign-in and operator
 * checks), so every base is relative to the page's origin.
 *
 * BASE_PATH must equal `kit.paths.base` in svelte.config.js (base.test.ts
 * checks it). Note for upstream: setting CANOPY_BASE_PATH='' at build time
 * gives back a root-served SPA that talks to its own origin.
 */

declare const __CANOPY_BASE_PATH__: string | undefined;

/** The SPA's path prefix (SvelteKit `paths.base`). */
export const BASE_PATH: string =
  typeof __CANOPY_BASE_PATH__ === 'string' ? __CANOPY_BASE_PATH__ : '/canopy';

/** The REST API, relative to the page's origin. */
export const API_BASE = `${BASE_PATH}/api/v1`;

/** The Phoenix socket mount, relative to the page's origin. */
export const WS_BASE = `${BASE_PATH}/socket`;

type LocationLike = { protocol: string; host: string; origin?: string };

function currentLocation(): LocationLike {
  const loc = (globalThis as { location?: LocationLike }).location;
  // Tests and non-browser tooling: a harmless loopback default.
  return loc ?? { protocol: 'http:', host: '127.0.0.1', origin: 'http://127.0.0.1' };
}

/** ws(s)://<page host>/canopy/socket/websocket, following the page's scheme. */
export function socketUrl(loc: LocationLike = currentLocation()): string {
  const scheme = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${loc.host}${WS_BASE}/websocket`;
}

/** The Phoenix v2 serializer socket URL the terminal and live runs open. */
export function phoenixSocketUrl(loc: LocationLike = currentLocation()): string {
  return `${socketUrl(loc)}?vsn=2.0.0`;
}

/** An absolute API URL, for `new URL(...)` callers (EventSource helpers). */
export function absoluteApiUrl(path: string, loc: LocationLike = currentLocation()): URL {
  const origin = loc.origin ?? `${loc.protocol}//${loc.host}`;
  return new URL(`${API_BASE}${path}`, origin);
}

/**
 * Prefixes a root-absolute app path ("/sessions") with BASE_PATH. Paths that
 * already carry it, relative paths, and other schemes pass through.
 */
export function withBase(path: string): string {
  if (!BASE_PATH || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//'))
    return path;
  if (
    path === BASE_PATH ||
    path.startsWith(`${BASE_PATH}/`) ||
    path.startsWith(`${BASE_PATH}?`) ||
    path.startsWith(`${BASE_PATH}#`)
  ) {
    return path;
  }
  return `${BASE_PATH}${path}`;
}

/** The app path without BASE_PATH, for active-route checks ("/canopy/sessions" -> "/sessions"). */
export function appPath(pathname: string): string {
  if (!BASE_PATH) return pathname;
  if (pathname === BASE_PATH) return '/';
  if (pathname.startsWith(`${BASE_PATH}/`)) return pathname.slice(BASE_PATH.length);
  return pathname;
}
