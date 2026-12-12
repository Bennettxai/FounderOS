import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';
import { swRegistration } from './register';

/**
 * Web Push on this device (W14-25; W14 §4.5 "Turning it on").
 *
 * - Push is available when upstream serves its VAPID key (the push routes
 *   mount only with keys; without them Settings shows Not configured).
 * - Permission is asked only from a tap: Settings, then Notifications, then
 *   "Turn on for this phone", or the Home card. Nothing here runs on load.
 * - On iOS it works only from the Home Screen app (16.4 or later); in a
 *   Safari tab the button explains how to add the app first.
 */

export const PUSH_KEY = ['push', 'vapid'] as const;

export const vapidKeyQuery = queryOptions({
  queryKey: PUSH_KEY,
  queryFn: async (): Promise<string | null> => {
    const { data, response } = await reach(() => api.GET('/api/v1/notifications/push/vapid-public-key'));
    if (response.status === 404 || response.status === 503) return null;
    if (!response.ok) throw new ApiError(`Checking web push failed (HTTP ${response.status}).`, response.status);
    const key = (data as { public_key?: unknown } | undefined)?.public_key;
    return typeof key === 'string' && key ? key : null;
  },
  retry: false,
  staleTime: 5 * 60_000,
});

export type PushSupport = { supported: boolean; ios: boolean; standalone: boolean };

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return { supported: false, ios: false, standalone: false };
  const nav = navigator as Navigator & { standalone?: boolean };
  const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches === true || nav.standalone === true;
  const supported = 'serviceWorker' in nav && 'PushManager' in window && 'Notification' in window;
  return { supported, ios, standalone };
}

/** What the switch shows. */
export type PushState = 'on' | 'off' | 'denied' | 'needs-home-screen' | 'unsupported';

export function pushStateFrom(s: PushSupport, permission: NotificationPermission | null, subscribed: boolean): PushState {
  if (s.ios && !s.standalone) return 'needs-home-screen';
  if (!s.supported) return 'unsupported';
  if (permission === 'denied') return 'denied';
  return permission === 'granted' && subscribed ? 'on' : 'off';
}

export async function currentPushState(): Promise<PushState> {
  const s = pushSupport();
  if ((s.ios && !s.standalone) || !s.supported) return pushStateFrom(s, null, false);
  const reg = await swRegistration();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  return pushStateFrom(s, Notification.permission, !!sub);
}

function urlBase64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function b64url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function post(path: '/api/v1/notifications/push/subscribe' | '/api/v1/notifications/push/unsubscribe', body: Record<string, string>) {
  const { error, response } = await reach(() => (path === '/api/v1/notifications/push/subscribe' ? api.POST(path, { body: body as { endpoint: string; p256dh: string; auth: string } }) : api.POST(path, { body: body as { endpoint: string } })));
  if (!response.ok) {
    const { message } = errorBodyMessage(error);
    throw new ApiError(message ?? `Saving this device for push failed (HTTP ${response.status}).`, response.status);
  }
}

/**
 * Turn push on for this device. Call only from a tap: it asks for permission,
 * subscribes with the server's key and saves the subscription.
 */
export async function turnOnPush(vapidKey: string): Promise<PushState> {
  const s = pushSupport();
  if (s.ios && !s.standalone) return 'needs-home-screen';
  if (!s.supported) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const reg = await swRegistration();
  if (!reg) throw new Error('The app is still starting. Try again in a moment.');
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidKey) }));
  await post('/api/v1/notifications/push/subscribe', { endpoint: sub.endpoint, p256dh: b64url(sub.getKey('p256dh')), auth: b64url(sub.getKey('auth')), user_agent: navigator.userAgent.slice(0, 200) });
  return 'on';
}

export async function turnOffPush(): Promise<PushState> {
  const reg = await swRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) {
    await post('/api/v1/notifications/push/unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe().catch(() => false);
  }
  return 'off';
}

export const PUSH_LINES: Record<PushState, string> = {
  on: 'Notifications are on for this phone.',
  off: 'Notifications are off for this phone.',
  denied: 'Notifications are blocked for this site. Allow them in the browser settings, then try again.',
  'needs-home-screen': 'On iPhone, notifications work from the Home Screen app. Tap Share, then Add to Home Screen, then open FounderOS from your Home Screen and turn them on there.',
  unsupported: "This browser can't show notifications from FounderOS.",
};

/** The Home card is shown once: dismissing it, or turning push on, hides it on this device. */
export const PUSH_CARD_KEY = 'fos-push-card-dismissed';
