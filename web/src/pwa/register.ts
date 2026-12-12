import type { PageToSw, SwToPage } from './types';

/**
 * Service worker registration (W14-16, W14-19; W14 §4.4).
 *
 * - Only on https origins and http://127.0.0.1 (a trustworthy origin for
 *   vite preview and the local Go server), never in Electron (window.fos):
 *   the packaged app's app:// scheme has no service workers and needs none.
 * - Production builds only; the dev server never registers one.
 * - Scope /.
 * - A new build never reloads the page by itself. When one is waiting the
 *   listeners hear `update-ready`; applyUpdate() tells it to take over and
 *   reloads once it has (the person tapped Reload).
 */

export type SwEnv = { protocol: string; hostname: string; inElectron: boolean; supported: boolean; production: boolean };

export function swEnv(): SwEnv {
  return {
    protocol: location.protocol,
    hostname: location.hostname,
    inElectron: typeof (window as { fos?: unknown }).fos !== 'undefined',
    supported: 'serviceWorker' in navigator,
    production: import.meta.env.PROD,
  };
}

/** Whether this page may register the service worker. */
export function swAllowed(e: SwEnv): boolean {
  if (!e.supported || e.inElectron || !e.production) return false;
  if (e.protocol === 'https:') return true;
  return e.protocol === 'http:' && e.hostname === '127.0.0.1';
}

type Listener = () => void;
const listeners = new Set<Listener>();
let waiting: ServiceWorker | null = null;
let registration: ServiceWorkerRegistration | null = null;

function announce(w: ServiceWorker | null) {
  if (!w) return;
  waiting = w;
  for (const l of listeners) l();
}

/** Called when a new build is waiting. Returns the unsubscribe. */
export function onUpdateReady(fn: Listener): () => void {
  listeners.add(fn);
  if (waiting) fn();
  return () => listeners.delete(fn);
}

export function updateWaiting(): boolean {
  return waiting !== null;
}

/** The person tapped Reload: let the waiting worker take over, then reload once. */
export function applyUpdate(): void {
  const w = waiting ?? registration?.waiting ?? null;
  if (!w) {
    location.reload();
    return;
  }
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return;
    reloaded = true;
    location.reload();
  });
  const msg: PageToSw = { kind: 'skip-waiting' };
  w.postMessage(msg);
}

/** The registration once it exists (push opt-in uses it). */
export async function swRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (registration) return registration;
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration('/')) ?? null;
}

/** Register /sw.js when allowed. Safe to call once at start-up. */
export async function registerServiceWorker(env: SwEnv = swEnv()): Promise<ServiceWorkerRegistration | null> {
  if (!swAllowed(env)) return null;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/', type: 'classic', updateViaCache: 'none' });
    registration = reg;
    // A build that finished installing before this page loaded.
    if (reg.waiting && navigator.serviceWorker.controller) announce(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        // installed with a controller already in charge: an update, not the first install.
        if (w.state === 'installed' && navigator.serviceWorker.controller) announce(w);
      });
    });
    navigator.serviceWorker.addEventListener('message', (e: MessageEvent<SwToPage>) => {
      if (e.data?.kind === 'update-ready') announce(reg.waiting ?? reg.installing);
    });
    // Look for a new build when the app comes back to the front.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void reg.update().catch(() => undefined);
    });
    return reg;
  } catch {
    return null;
  }
}
