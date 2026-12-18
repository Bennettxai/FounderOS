/**
 * Where FounderOS lives and which URLs may go where. Pure: used by the main
 * process (config, navigation guards, IPC sender checks) and the renderer
 * (the APPS webview's address).
 */

/** The FounderOS operator server on this Mac. Set FOUNDEROS_URL for one elsewhere. */
export const DEFAULT_FOUNDEROS_URL = 'http://127.0.0.1:4100';
export const CONTENT_URL = 'founderos-content://app/';

export type BaseUrl = {
  /** Origin plus any path prefix, never a trailing slash. */
  url: string;
  origin: string;
  source: 'env' | 'default';
  /** Set when FOUNDEROS_URL was present but unusable. */
  warning: string | null;
};

function normalizeBase(raw: string): { url: string; origin: string } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password || u.search || u.hash) return null;
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), origin: u.origin };
}

/** FOUNDEROS_URL when it is a plain http(s) URL, else the mini. */
export function resolveBaseUrl(env: Record<string, string | undefined>): BaseUrl {
  const raw = env.FOUNDEROS_URL?.trim() ?? '';
  if (raw) {
    const parsed = normalizeBase(raw);
    if (parsed) return { ...parsed, source: 'env', warning: null };
  }
  return {
    url: DEFAULT_FOUNDEROS_URL,
    origin: DEFAULT_FOUNDEROS_URL,
    source: 'default',
    warning: raw ? `FOUNDEROS_URL "${raw}" is not a plain http(s) URL; using ${DEFAULT_FOUNDEROS_URL}` : null,
  };
}

/** The address of one FounderOS page. `route` must be an absolute path. */
export function appUrl(base: string, route: string): string {
  if (route === '/content') return CONTENT_URL;
  if (!route.startsWith('/') || route.startsWith('//')) {
    throw new Error(`route must be an absolute path, got "${route}"`);
  }
  return base + route;
}

const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** Only web and mail links ever reach shell.openExternal. */
export function isSafeExternalUrl(url: string): boolean {
  const u = parse(url);
  return u !== null && EXTERNAL_PROTOCOLS.has(u.protocol);
}

/**
 * What an embedded FounderOS page may do with a navigation: stay in the app
 * (same origin, inside the base path), go to the default browser (any other
 * web or mail link), or nothing at all.
 */
export function guestNavigation(url: string, base: string): 'allow' | 'external' | 'block' {
  if (url === CONTENT_URL) return 'allow';
  const u = parse(url);
  const b = parse(base);
  if (!u || !b || !EXTERNAL_PROTOCOLS.has(u.protocol)) return 'block';
  if (u.protocol === 'mailto:') return 'external';
  const prefix = b.pathname.replace(/\/+$/, '');
  const insidePrefix = prefix === '' || u.pathname === prefix || u.pathname.startsWith(`${prefix}/`);
  return u.origin === b.origin && insidePrefix ? 'allow' : 'external';
}

/**
 * The renderer that may call the preload API: the Vite dev server in dev, or
 * exactly the built index.html on disk.
 */
export function isTrustedRendererUrl(
  url: string,
  where: { devServerUrl: string | null; rendererFile: string },
): boolean {
  const u = parse(url);
  if (!u) return false;
  if (where.devServerUrl) {
    const dev = parse(where.devServerUrl);
    if (dev && u.origin === dev.origin) return true;
  }
  if (u.protocol === 'file:') {
    try {
      return decodeURIComponent(u.pathname) === where.rendererFile;
    } catch {
      return false;
    }
  }
  return false;
}
