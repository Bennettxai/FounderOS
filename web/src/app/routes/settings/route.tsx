import { createFileRoute, redirect } from '@tanstack/react-router';
import { z } from 'zod';
import { SettingsFrame } from '@/modules/settings/frame';
import { TABS } from '@/modules/settings/model';

/**
 * /settings and its tabs (M12 §3). The library settings block's tabs keep
 * the tab in `?section=` as they switch; a URL that still carries it goes to
 * that tab's own route.
 */
export const Route = createFileRoute('/settings')({
  validateSearch: z.object({ section: z.string().optional().catch(undefined) }),
  beforeLoad: ({ search }) => {
    const tab = search.section ? TABS.find((t) => t.id === search.section) : undefined;
    if (search.section) throw redirect({ href: tab?.href ?? '/settings', replace: true });
  },
  component: SettingsFrame,
});
