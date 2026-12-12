import { useEffect, useState } from 'react';

/**
 * Graph tokens (M07 §3.2.11). They are aliases of library tokens in
 * src/styles/fos.css, per ground and accent. The renderer reads the computed
 * values once per change of data-ground or data-accent on <html> (a
 * MutationObserver), never per frame.
 */
export const KG_TOKENS = [
  '--kg-ink',
  '--kg-muted',
  '--kg-edge',
  '--kg-accent',
  '--kg-mem',
  '--kg-synapse',
  '--kg-person',
  '--kg-agent',
  '--kg-skill',
  '--kg-tool',
  '--kg-ground',
] as const;
export type KgToken = (typeof KG_TOKENS)[number];
export type GraphTokens = Record<KgToken, string> & { ground: string; accent: string };

export const OBSERVED_ATTRIBUTES = ['data-ground', 'data-accent'] as const;

/** Read every graph token's computed value (one getComputedStyle call). */
export function readTokens(root: HTMLElement = document.documentElement): GraphTokens {
  const cs = getComputedStyle(root);
  const out = { ground: root.getAttribute('data-ground') ?? '', accent: root.getAttribute('data-accent') ?? '' } as GraphTokens;
  for (const t of KG_TOKENS) out[t] = cs.getPropertyValue(t).trim();
  return out;
}

/** Call cb with fresh tokens whenever the ground or accent changes. Returns the stop function. */
export function observeTokens(cb: (t: GraphTokens) => void, root: HTMLElement = document.documentElement): () => void {
  let last = `${root.getAttribute('data-ground')}|${root.getAttribute('data-accent')}`;
  const mo = new MutationObserver(() => {
    const now = `${root.getAttribute('data-ground')}|${root.getAttribute('data-accent')}`;
    if (now === last) return;
    last = now;
    cb(readTokens(root));
  });
  mo.observe(root, { attributes: true, attributeFilter: [...OBSERVED_ATTRIBUTES] });
  return () => mo.disconnect();
}

/** The current graph tokens, re-read on a ground or accent change. */
export function useGraphTokens(): GraphTokens {
  const [tokens, setTokens] = useState<GraphTokens>(() => readTokens());
  useEffect(() => observeTokens(setTokens), []);
  return tokens;
}
