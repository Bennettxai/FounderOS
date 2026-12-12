/**
 * FounderOS patch (a), W13-22: `$app/navigation` with the SPA's base path.
 *
 * Upstream calls goto('/sessions/...') and friends with root-absolute app
 * paths, which is right only when the SPA is served at "/". FounderOS serves
 * it at /canopy/, so vite.config.ts points every `$app/navigation` import in
 * src/ at this module, which prefixes BASE_PATH (lib/api/base.ts) and is
 * otherwise SvelteKit's own module.
 */
import * as kit from '$app/navigation';
import { withBase } from '$lib/api/base.js';

export * from '$app/navigation';

type Href = Parameters<typeof kit.goto>[0];

function based<T extends Href>(url: T): T {
  return (typeof url === 'string' ? withBase(url) : url) as T;
}

export const goto: typeof kit.goto = (url, opts) => kit.goto(based(url), opts);
export const preloadData: typeof kit.preloadData = (href) => kit.preloadData(based(href));
export const preloadCode: typeof kit.preloadCode = (pathname) => kit.preloadCode(based(pathname));
export const pushState: typeof kit.pushState = (url, state) => kit.pushState(based(url), state);
export const replaceState: typeof kit.replaceState = (url, state) =>
  kit.replaceState(based(url), state);
