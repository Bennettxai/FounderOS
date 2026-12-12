import { useEffect } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { sse } from '@/api/stream';
import { apiError, reach } from './api-error';

/**
 * Upstream notifications: the unread count for the bell, the list for the
 * inbox, and the user's stream (`/api/v1/notifications/stream`), which
 * invalidates both. Keys start with `notifications`.
 */
export type Notification = components['schemas']['Notification'];

export const NOTIFICATIONS_KEY = ['notifications'] as const;
export const NOTIFICATIONS_STREAM_PATH = '/api/v1/notifications/stream';
/** Stream events that change the count or the list. */
export const NOTIFICATION_STREAM_EVENTS = ['notification', 'read_sync'] as const;

export const unreadCountQuery = queryOptions({
  queryKey: [...NOTIFICATIONS_KEY, 'unread-count'],
  queryFn: async (): Promise<number> => {
    const { data, error, response } = await reach(() => api.GET('/api/v1/notifications/unread-count'));
    if (!response.ok || !data) throw apiError(response.status, error, `The unread count failed (HTTP ${response.status}).`);
    return data.count;
  },
  retry: false,
});

/** The unread count, or null while it isn't known (the bell then shows none). */
export function useUnreadCount(): number | null {
  const { data } = useQuery(unreadCountQuery);
  return typeof data === 'number' && data >= 0 ? data : null;
}

export const NOTIFICATIONS_PAGE_SIZE = 50;

export const notificationsQuery = queryOptions({
  queryKey: [...NOTIFICATIONS_KEY, 'list'],
  queryFn: async (): Promise<Notification[]> => {
    const { data, error, response } = await reach(() =>
      api.GET('/api/v1/notifications', { params: { query: { page: 1, page_size: NOTIFICATIONS_PAGE_SIZE } } }),
    );
    if (!response.ok || !data) throw apiError(response.status, error, `Loading notifications failed (HTTP ${response.status}).`);
    return data.data;
  },
});

/** Keep the user's notification stream open while mounted. */
export function useNotificationStream(enabled = true): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const handle = sse(NOTIFICATIONS_STREAM_PATH, (msg) => {
      if ((NOTIFICATION_STREAM_EVENTS as readonly string[]).includes(msg.event)) void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
    }, { workspaceId: null, events: NOTIFICATION_STREAM_EVENTS });
    return handle.close;
  }, [enabled, queryClient]);
}
