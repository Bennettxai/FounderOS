import { useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { ConductorBar, focusConductorComposer } from '@/modules/agents/public';

/**
 * The conductor bar's frame (C-66) and the Needs you tray's frame (C-67).
 * C draws the frame, bottom centre, clamp(480px, 50vw, 760px) wide, with the
 * Add window button to its right; A fills the bar (A-01's ConductorBar) and
 * the tray's items (a provider A registers). The stage keeps a 96 px safe
 * area under it (SAFE_AREA_PX), so Fit and arrange never place a window here.
 */

export { focusConductorComposer };

export function ConductorFrame({ spaceId, addMenu }: { spaceId: string; addMenu: ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex items-end justify-center gap-2 px-4" data-conductor-frame>
      <NeedsYouTray />
      <div className="pointer-events-auto" style={{ width: 'clamp(480px, 50vw, 760px)', maxWidth: '100%' }}>
        <ConductorBar spaceId={spaceId} />
      </div>
      <div className="pointer-events-auto">{addMenu}</div>
    </div>
  );
}

// ---- Needs you: A registers the provider; C draws the pill and the tray ----

export type NeedsYouItem = { id: string; title: string; detail?: string; href?: string };
export type NeedsYouProvider = { count: () => number; subscribe: (l: () => void) => () => void; Items: ComponentType<{ onDone: () => void }> };

let provider: NeedsYouProvider | null = null;
const listeners = new Set<() => void>();
const NONE = { count: () => 0, subscribe: () => () => {} };

/** A's hook into the tray (A owns the items and their actions). Returns an unregister. */
export function registerNeedsYou(p: NeedsYouProvider): () => void {
  provider = p;
  listeners.forEach((l) => l());
  return () => {
    if (provider === p) provider = null;
    listeners.forEach((l) => l());
  };
}

function useProvider(): NeedsYouProvider | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => provider,
  );
}

export const NOTHING_NEEDS_YOU = 'Nothing needs you';

export function NeedsYouTray() {
  const p = useProvider();
  const src = p ?? NONE;
  const count = useSyncExternalStore(src.subscribe, src.count);
  return (
    <Popover>
      {/* Named by what it shows ("Needs you 2"), so the label and the text agree (C-26, axe label-content-name-mismatch). */}
      <PopoverTrigger render={<Button variant="secondary" size="sm" className="pointer-events-auto" data-needs-you />}>
        Needs you <Badge>{count}</Badge>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-[360px]" data-needs-you-tray>
        <PopoverTitle>Needs you</PopoverTitle>
        {p && count > 0 ? (
          <p.Items onDone={() => undefined} />
        ) : (
          <Empty inline>
            <EmptyHeader>
              <EmptyTitle>{NOTHING_NEEDS_YOU}</EmptyTitle>
              <EmptyDescription>Approvals and questions from your agents show up here.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </PopoverContent>
    </Popover>
  );
}
