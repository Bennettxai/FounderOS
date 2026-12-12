/**
 * The service worker's message contract (spec/v2/workstreams/W14-mobile.md §6).
 * Shared by web/src/sw.ts and the page.
 */

/** The `data` of upstream's push payload (webpush_service.go SendNotification). `url` is ignored: it is "/" for every FounderOS notification. */
export type PushData = { notification_id: string; type: string; url: string };

/** The whole payload upstream sends. */
export type PushPayload = {
  title: string;
  body?: string;
  icon?: string;
  badge?: string;
  tag?: string;
  data?: Partial<PushData> & Record<string, unknown>;
};

/** SW to page. */
export type SwToPage = { kind: 'update-ready' };
/** Page to SW. */
export type PageToSw = { kind: 'skip-waiting' };

/** The tag the SW gives each notification, so two approvals are two notifications (upstream tags by type). */
export function notificationTag(id: string): string {
  return `fos:${id}`;
}

/** Where a notification click goes: /n/<id>, which resolves the real target. */
export function notificationPath(id: string): string {
  return `/n/${encodeURIComponent(id)}`;
}
