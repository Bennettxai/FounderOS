/**
 * FounderOS patch (a), W13-22: root-absolute links follow the base path.
 *
 * Upstream writes `<a href="/sessions/...">` in about 100 places. Served at
 * /canopy/, those would leave the SPA (and the FounderOS window locks
 * navigation to /canopy/). Instead of editing every template, the root layout
 * starts this observer: every anchor whose href is a root-absolute path
 * outside BASE_PATH gets the prefix, before SvelteKit's router or the browser
 * reads it (clicks, hover preloading, middle clicks and copy link alike).
 */
import { BASE_PATH, withBase } from '$lib/api/base.js';

export function fixHref(el: Element): void {
  if (el.tagName !== 'A' && el.tagName !== 'AREA') return;
  const href = el.getAttribute('href');
  if (!href) return;
  const next = withBase(href);
  if (next !== href) el.setAttribute('href', next);
}

function fixTree(root: ParentNode): void {
  if (root instanceof Element) fixHref(root);
  for (const a of root.querySelectorAll('a[href^="/"], area[href^="/"]')) fixHref(a);
}

/** Starts rewriting links under root; returns a stop function. */
export function startBaseLinks(root: Document | Element = document): () => void {
  if (!BASE_PATH || typeof MutationObserver === 'undefined') return () => {};
  fixTree(root);
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes' && r.target instanceof Element) fixHref(r.target);
      for (const n of r.addedNodes) if (n instanceof Element) fixTree(n);
    }
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['href'],
  });
  return () => observer.disconnect();
}
