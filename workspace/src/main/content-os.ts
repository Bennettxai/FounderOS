import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { net, type Session } from 'electron';
import { CONTENT_URL } from '../shared/urls';

/** The team calendar's site, from FOUNDEROS_CONTENT_URL (https only). None is built in. */
function teamSite(raw: string | undefined): string {
  try {
    const u = new URL(raw ?? '');
    return u.protocol === 'https:' ? u.origin : '';
  } catch {
    return '';
  }
}
const TEAM = teamSite(process.env.FOUNDEROS_CONTENT_URL);
const ORIGIN = CONTENT_URL.slice(0, -1);
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.md': 'text/plain; charset=utf-8',
  '.json': 'application/json',
};
const PRIVATE = {
  'cache-control': 'no-store',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob: https:; media-src 'self' blob: https:; frame-src https://drive.google.com; connect-src 'self'; base-uri 'none'; form-action 'none'",
};

type Send = (url: string, options: RequestInit) => Promise<Response>;

// Session.fetch rejects manual redirects. The gate's 303 sets the session cookie, but
// following it would download the hosted UI. Read the redirect event and stop there.
export function contentTransport(apps: Session): Send {
  return (url, init) => {
    const route = new URL(url).pathname;
    if (route !== '/__auth' && route !== '/__logout') return apps.fetch(url, init);
    return new Promise((resolve, reject) => {
      const req = net.request({ url, session: apps, method: 'POST', credentials: 'include', redirect: 'manual' });
      new Headers(init.headers).forEach((value, key) => req.setHeader(key, value));
      req.on('error', reject);
      req.once('redirect', (status, _, target) => {
        resolve(new Response(null, { status: target === new URL('/', url).href ? status : 403 }));
      });
      req.once('response', (res) => {
        resolve(new Response(null, { status: res.statusCode >= 400 ? res.statusCode : 502 }));
        req.abort();
      });
      req.end(init.body instanceof ArrayBuffer ? Buffer.from(init.body) : undefined);
    });
  };
}

/** Registered only in the sandboxed Apps session. No listening port or filesystem URL. */
export function contentHandler(directory: string, send: Send) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const route = url.pathname;
    const origin = request.headers.get('origin');
    const denied = () => new Response('Unavailable', { status: 403, headers: PRIVATE });
    if (!request.url.startsWith(CONTENT_URL) || (origin && origin !== ORIGIN)) return denied();
    const post = request.method === 'POST';
    if (!post && request.method !== 'GET') return denied();
    const gate = route === '/__auth' || route === '/__logout';
    const review = /^\/review\/[\w/-]+\.mp4$/.test(route);
    if (gate || review || route === '/api/state' || route === '/api/social') {
      // Electron omits Origin on same-scheme requests. Require a non-simple header and never grant preflight.
      if ((gate && (!post || url.search)) || (review && post) || (post && request.headers.get('x-calendar-client') !== 'desktop')) return denied();
      const headers = new Headers();
      const range = request.headers.get('range');
      if (range && !post) headers.set('range', range);
      if (post && route !== '/__logout') {
        const type = request.headers.get('content-type') ?? '';
        if (type.split(';')[0] !== (gate ? 'application/x-www-form-urlencoded' : 'application/json')) return denied();
        headers.set('content-type', type);
      }
      try {
        if (!TEAM) throw new Error('no team calendar site is configured');
        const res = await send(TEAM + route + url.search, {
          method: request.method, headers, credentials: 'include', redirect: 'manual', cache: 'no-store',
          body: post ? await request.arrayBuffer() : undefined,
        });
        // The gate redirects to the website on success. The local client reloads itself instead.
        if (gate && res.status === 303) return new Response(null, { status: 204, headers: PRIVATE });
        if (res.status >= 300 && res.status < 400) return denied();
        const out = new Headers(PRIVATE);
        for (const name of ['content-type', 'content-range', 'accept-ranges']) {
          const value = res.headers.get(name);
          if (value) out.set(name, value);
        }
        return new Response(res.body, { status: res.status, headers: out });
      } catch {
        return Response.json({ error: 'Team calendar unavailable. Your change has not been confirmed.' }, { status: 503, headers: PRIVATE });
      }
    }
    if (post || !/^\/(?:$|favicon\.ico$|favicon-32\.png$|apple-touch-icon\.png$|(?:assets|thumbs|machines|scripts|research)\/[\w./-]+$)/.test(route)) return denied();
    const asset = route === '/' ? 'index.html' : route.slice(1);
    const type = TYPES[path.extname(asset)];
    if (!type || (asset !== 'index.html' && type.startsWith('text/html'))) return denied();
    try {
      const root = await realpath(directory);
      const file = path.join(root, asset);
      if (!file.startsWith(root + path.sep) || await realpath(file) !== file) return denied();
      return new Response(new Uint8Array(await readFile(file)), { headers: { ...PRIVATE, 'content-type': type } });
    } catch {
      return new Response('Content OS is not installed on this Mac. Build the local calendar and reload.', { status: 503, headers: { ...PRIVATE, 'content-type': 'text/plain' } });
    }
  };
}
