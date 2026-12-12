import * as React from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Outlet, useLocation } from '@tanstack/react-router';
import { SettingsBlock } from '@/components/settings';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { getWorkspaceId } from '@/api/workspace';
import { refreshSettings } from './api';
import { anyDirty, discardAll, saveAll, useDraftsVersion } from './drafts';
import { TABS, tabForPath, type TabId } from './model';

/**
 * The Settings frame (§3): the library `settings` block, whose tabs are the
 * Settings routes and whose save bar and toast serve every form. The active
 * tab's panel holds the route's Outlet. The block's tabs keep the chosen tab
 * in `?section=`; the /settings route turns that into the tab's own route
 * (replacing the entry, as tab strips do), and the block re-opens on the
 * route's tab, so a link or Back lands on the right tab too.
 */
export function SettingsFrame() {
  const qc = useQueryClient();
  const active = tabForPath(useLocation({ select: (l) => l.pathname }));
  useDraftsVersion();
  useRefocusTab(active);
  const sections = TABS.map((t) => ({
    id: t.id,
    label: t.label,
    content: t.id === active ? <Outlet /> : <Skeleton lines={3} />,
  }));
  return (
    <Page data-module="settings">
      <PageHeader title="Settings" caption="Run the workspace: its profile, people, models, your own account and the first-run checklist." />
      <PageBody>
        {/* The block is keyed by tab, so it remounts on every switch. PageBody animates its direct children's
            arrival, so the stable wrapper takes it once per visit and the tab bar no longer rises again (W03-05).
            W02-12: the block's tab list scrolls in its own box with the active tab in view (kit TabsList
            overflow="scroll", L-W02-2); this wrapper is a PageBody grid item, so it may shrink below that list. */}
        <div data-region="settings.tabs" className="min-w-0">
          <SettingsBlock
            key={active}
            sections={sections}
            defaultSection={active}
            dirty={anyDirty()}
            onSave={async () => {
              await saveAll();
              await refreshSettings(qc);
            }}
            onDiscard={discardAll}
            savedMessage="Settings saved"
          />
        </div>
      </PageBody>
    </Page>
  );
}

/** After a tab change re-opens the block, keep keyboard focus on the chosen tab. */
function useRefocusTab(active: TabId) {
  const first = React.useRef(true);
  React.useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const el = document.querySelector<HTMLElement>('[data-slot="settings"] [role="tab"][aria-selected="true"]');
    if (el && document.activeElement === document.body) el.focus();
  }, [active]);
}

/** Route loaders warm the tab's queries (§6.6); views show their own states. */
export function prefetch(qc: QueryClient, ...queries: { queryKey: readonly unknown[] }[]) {
  if (!getWorkspaceId()) return;
  for (const q of queries) void qc.prefetchQuery(q as Parameters<QueryClient['prefetchQuery']>[0]);
}
