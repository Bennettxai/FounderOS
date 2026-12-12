/**
 * FounderOS's service worker (W14-16, W14-24; spec/v2/workstreams/W14-mobile.md §4.4, §4.5).
 * Built by vite-plugin-pwa's injectManifest strategy, so the precache list
 * is injected at build and the push handling is ours.
 *
 * - Precache: the app shell only (index.html, the entry chunk and its CSS,
 *   the icons). Route chunks are hashed and immutable; they join a cache of
 *   their own the first time they load, so a screen you opened online opens
 *   offline too.
 * - Navigations fall back to index.html, except the deny-list: the API,
 *   Canopy's own SPA (W13), the worker and hook prefixes and uploads.
 * - Nothing from the API is ever cached: authenticated responses never go
 *   into Cache Storage (R04 §4.2). Only same-origin /assets/* is.
 * - A new build waits. The page shows "A new version is ready." and posts
 *   skip-waiting when the person taps Reload; the SW never takes over on its
 *   own (no flicker, master §3.4).
 * - Push: each notification gets its own tag, fos:<notification_id>
 *   (upstream tags by type, which would fold every approval into one), and a
 *   click opens /n/<id>, which resolves the real target.
 */
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { notificationPath, notificationTag, type PageToSw, type PushPayload, type SwToPage } from './pwa/types';

// Minimal service worker types: the app's tsconfig uses the DOM lib, and the
// WebWorker lib can't be loaded beside it.
type ExtendableEvent = Event & { waitUntil(p: Promise<unknown>): void };
type PushEvent = ExtendableEvent & { data: { json(): unknown; text(): string } | null };
type NotificationEvent = ExtendableEvent & { notification: Notification & { data?: { notification_id?: string } } };
type MessageEventSw = ExtendableEvent & { data: unknown };
type WindowClient = { url: string; focused: boolean; focus(): Promise<WindowClient>; navigate(url: string): Promise<WindowClient | null>; postMessage(m: unknown): void };
type SwScope = {
  location: Location;
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(o: { type: 'window'; includeUncontrolled: boolean }): Promise<WindowClient[]>;
    openWindow(url: string): Promise<WindowClient | null>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'push', fn: (e: PushEvent) => void): void;
  addEventListener(type: 'notificationclick', fn: (e: NotificationEvent) => void): void;
  addEventListener(type: 'message', fn: (e: MessageEventSw) => void): void;
  addEventListener(type: 'install' | 'activate', fn: (e: ExtendableEvent) => void): void;
  addEventListener(type: 'fetch', fn: (e: ExtendableEvent & { request: Request; respondWith(r: Promise<Response>): void }) => void): void;
  __WB_MANIFEST: { url: string; revision: string | null }[];
};
declare const self: SwScope;

/** Paths a navigation never falls back for (W14 §4.4). */
export const NAVIGATION_DENY: RegExp[] = [/^\/api(\/|$)/, /^\/canopy(\/|$)/, /^\/fos-worker(\/|$)/, /^\/fos-hooks(\/|$)/, /^\/uploads(\/|$)/];

/** The cache that holds hashed route chunks. Never an API response. */
const ASSETS = 'fos-assets-v1';

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: NAVIGATION_DENY }));

// Hashed route chunks: cache first, same origin and /assets/ only.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith('/assets/')) return;
  e.respondWith(
    caches.open(ASSETS).then(async (cache) => {
      const hit = await cache.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok && res.type === 'basic') void cache.put(e.request, res.clone());
      return res;
    }),
  );
});

self.addEventListener('install', (e) => {
  // An update while a page is open: tell it, and wait (registerType prompt).
  if (!self.registration.active) return;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
      const msg: SwToPage = { kind: 'update-ready' };
      for (const c of all) c.postMessage(msg);
    }),
  );
});

self.addEventListener('message', (e) => {
  const m = e.data as PageToSw | null;
  if (m && m.kind === 'skip-waiting') void self.skipWaiting();
});

function payloadOf(e: PushEvent): PushPayload {
  if (!e.data) return { title: 'FounderOS' };
  try {
    const p = e.data.json() as PushPayload;
    return p && typeof p.title === 'string' ? p : { title: 'FounderOS' };
  } catch {
    return { title: 'FounderOS', body: e.data.text() };
  }
}

self.addEventListener('push', (e) => {
  const p = payloadOf(e);
  const id = typeof p.data?.notification_id === 'string' ? p.data.notification_id : null;
  e.waitUntil(
    self.registration.showNotification(p.title || 'FounderOS', {
      body: p.body,
      icon: p.icon || '/icon-192.png',
      badge: p.badge || '/badge-72.png',
      // Our own tag, never upstream's type tag.
      tag: id ? notificationTag(id) : undefined,
      data: { notification_id: id },
    }),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const id = e.notification.data?.notification_id;
  const target = new URL(id ? notificationPath(id) : '/', self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (all) => {
      const open = all.find((c) => new URL(c.url).origin === self.location.origin);
      if (open) {
        const nav = await open.navigate(target).catch(() => null);
        await (nav ?? open).focus();
        return;
      }
      await self.clients.openWindow(target);
    }),
  );
});
