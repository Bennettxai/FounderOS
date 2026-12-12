/**
 * FounderOS's Content Security Policy (W01-SEC-05c), in one place.
 *
 * Three servers send it: the Electron shell's app:// handler
 * (desktop/src/main/app-protocol.ts), Vite's dev and preview servers
 * (vite-csp.ts), and from P1 the Go server for web/dist (W15-04). Each passes
 * the hashes of the inline scripts in the index.html it serves, computed from
 * the file, never typed: today that is `fos-appearance-init` (index.html), and
 * in dev also the React refresh preamble.
 *
 * Beyond W01's base policy: styles allow inline (the kit, Base UI and Vite's
 * dev CSS inject <style> and style attributes; scripts are the risk, and they
 * stay hash-only); the API origin is allowed for images, media and frames
 * (Studio's media links, the MIOSA viewer the fake serves) and for its
 * WebSockets (the compute exec stream); workers may come from blob:.
 *
 * Pure: node:crypto only, so the desktop main bundle and the Vite config can
 * both import it.
 */
import { createHash } from 'node:crypto';

const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

/** `'sha256-…'` for every inline script in `html`, in document order. */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(INLINE_SCRIPT)) {
    const attrs = m[1] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const digest = createHash('sha256')
      .update(m[2] ?? '', 'utf8')
      .digest('base64');
    const source = `'sha256-${digest}'`;
    if (!out.includes(source)) out.push(source);
  }
  return out;
}

/** The origin of an http(s) URL, or null. */
export function httpOrigin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** ws://host for http://host, wss:// for https://. */
export function socketOrigin(origin: string): string {
  return origin.replace(/^http(s?):\/\//, 'ws$1://');
}

/** FOS_CSP_FRAME_SRC: http(s) origins separated by spaces or commas; anything else is dropped. */
export function parseFrameSrc(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(/[\s,]+/)
    .map((s) => httpOrigin(s.trim()))
    .filter((s): s is string => s !== null);
}

export interface CspInput {
  /** The FounderOS API (FOUNDEROS_API_URL / VITE_FOS_API_URL). */
  api: string;
  /** From inlineScriptHashes(). */
  scriptHashes: string[];
  /** FOS_CSP_FRAME_SRC, parsed. */
  frameSrc?: string[];
  /** Extra connect-src entries, e.g. Vite's HMR socket in dev. */
  connectExtra?: string[];
}

export function contentSecurityPolicy(input: CspInput): string {
  const api = httpOrigin(input.api);
  const apiSources = api ? [api] : [];
  const apiSockets = api ? [socketOrigin(api)] : [];
  const frames = [...apiSources, ...(input.frameSrc ?? [])];
  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", ...input.scriptHashes]],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:', ...apiSources]],
    ['media-src', ["'self'", 'blob:', ...apiSources]],
    ['font-src', ["'self'", 'data:']],
    ['connect-src', ["'self'", ...apiSources, ...apiSockets, ...(input.connectExtra ?? [])]],
    ['frame-src', ["'self'", ...frames]],
    ['worker-src', ["'self'", 'blob:']],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
  ];
  return directives.map(([name, sources]) => `${name} ${[...new Set(sources)].join(' ')}`).join('; ');
}
