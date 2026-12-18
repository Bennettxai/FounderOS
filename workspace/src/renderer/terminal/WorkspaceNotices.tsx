/**
 * The brief notices of TERMINAL's workspace actions, in the bottom right
 * corner: "Path copied", or why Finder or Paradev could not be opened. Each
 * goes away on its own after a few seconds (workspace-actions.ts) or when its
 * cross is pressed. A failure is announced as an alert.
 */
import { cn } from '@superset/ui/utils';
import { Check, CircleAlert, X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import type { NoticeStore } from './workspace-actions';

export function WorkspaceNotices({ store }: { store: NoticeStore }) {
  const notices = useSyncExternalStore(store.subscribe, store.get);
  if (notices.length === 0) return null;
  return (
    <div className="pointer-events-none absolute right-3 bottom-3 z-50 flex max-w-[min(26rem,calc(100%-1.5rem))] flex-col items-end gap-2" data-workspace-notices="">
      {notices.map((notice) => {
        const failed = notice.tone === 'error';
        const Icon = failed ? CircleAlert : Check;
        return (
          <div
            key={notice.id}
            role={failed ? 'alert' : 'status'}
            data-workspace-notice={notice.tone}
            className="pointer-events-auto flex items-start gap-2 rounded-md border border-border bg-popover py-2 pr-1.5 pl-2.5 text-xs text-popover-foreground shadow-md"
          >
            <Icon className={cn('mt-px size-3.5 shrink-0', failed ? 'text-destructive' : 'text-emerald-500')} strokeWidth={1.75} />
            <span className="min-w-0 cursor-text leading-snug break-words select-text">{notice.text}</span>
            <button
              type="button"
              className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              aria-label="Dismiss"
              onClick={() => store.dismiss(notice.id)}
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
