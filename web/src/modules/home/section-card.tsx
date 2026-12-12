import * as React from 'react';
import { useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorLine } from '@/components/ui/error-line';
import { SampleBadge } from '@/components/ui/sample-badge';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { refreshSections, type SectionMeta, type SectionName } from './api';
import { statusLine } from './model';

/**
 * Home's per-render context: sample mode disables every action (§3.5).
 * `variant: 'widget'` (2.2, P-apps.md §8): the card is a canvas widget's
 * body, so it drops its card chrome and title, which the widget frame carries.
 */
export type HomeCardVariant = 'page' | 'widget';
export const HomeContext = React.createContext<{
  sample: boolean;
  onSelect: (id: string | null) => void;
  variant?: HomeCardVariant;
}>({ sample: false, onSelect: () => undefined, variant: 'page' });
export const useHome = () => React.useContext(HomeContext);

export const SAMPLE_REASON = 'Sample data';

/** Provider hrefs are whole paths with a query ("/agents?agent=..."): navigate in the app, keep the link. */
export function useHrefNav() {
  const router = useRouter();
  return React.useCallback(
    (href: string | null | undefined) => (e: React.MouseEvent) => {
      if (!href || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!href.startsWith('/')) return;
      e.preventDefault();
      router.history.push(href);
    },
    [router],
  );
}

/** Refetch one section (Retry). A widget body refetches its own one-section read. */
export function useRetry(name: SectionName) {
  const qc = useQueryClient();
  const { sample, variant } = useHome();
  const [busy, setBusy] = React.useState(false);
  return {
    busy,
    retry: () => {
      setBusy(true);
      const run = variant === 'widget' ? qc.invalidateQueries({ queryKey: ['home', 'widget', name] }) : refreshSections(qc, sample, [name], statusLine);
      void run
        .catch(() => undefined)
        .finally(() => setBusy(false));
    },
  };
}

export function SectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2" data-testid="home-skeleton">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={i === rows - 1 ? 'h-9 w-2/3' : 'h-9'} />
      ))}
    </div>
  );
}

export type SectionCardProps = {
  name: SectionName;
  title: string;
  /** undefined while the payload loads. */
  section: (SectionMeta & { data?: unknown }) | undefined;
  description?: React.ReactNode;
  action?: React.ReactNode;
  skeleton?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
  /** Defaults to the HomeContext's variant. */
  variant?: HomeCardVariant;
} & Omit<React.ComponentProps<'div'>, 'title' | 'children'>;

/**
 * One Home card's frame: its title, the sample badge, and the common states
 * (§3.2): loading keeps the card's layout with skeletons, error and timeout
 * show the real message with a Retry that refetches only this section.
 */
export function SectionCard({ name, title, section, description, action, skeleton, className, children, variant, ...rest }: SectionCardProps) {
  const { sample, variant: ctxVariant } = useHome();
  const { busy, retry } = useRetry(name);
  const state = section?.state ?? 'loading';
  const widget = (variant ?? ctxVariant) === 'widget';
  const Frame = widget ? 'div' : Card;
  return (
    <Frame
      {...rest}
      data-section={name}
      data-state={state}
      data-variant={widget ? 'widget' : undefined}
      aria-busy={state === 'loading' || undefined}
      className={cn(widget ? 'flex min-w-0 flex-col gap-3' : 'fos-home-card flex min-w-0 flex-col gap-3', className)}
    >
      {widget ? (
        action || (description && (state === 'ready' || state === 'empty')) ? (
          <div className="flex min-w-0 items-center justify-between gap-2">
            {description && (state === 'ready' || state === 'empty') ? <p className="m-0 text-cap text-g-muted">{description}</p> : <span />}
            {action}
          </div>
        ) : null
      ) : (
        <CardHeader className="p-0">
          <CardTitle className="flex items-center gap-2">
            {title}
            {sample ? <SampleBadge /> : null}
          </CardTitle>
          {description && (state === 'ready' || state === 'empty') ? <CardDescription>{description}</CardDescription> : null}
          {action ? <CardAction>{action}</CardAction> : null}
        </CardHeader>
      )}
      {state === 'loading' ? (
        (skeleton ?? <SectionSkeleton />)
      ) : state === 'error' || state === 'timeout' ? (
        <ErrorLine
          data-testid="home-section-error"
          action={
            <Button size="sm" variant="ghost" busy={busy} onClick={retry}>
              Retry
            </Button>
          }
        >
          {state === 'timeout' ? 'Took too long.' : (section?.error?.message ?? 'This section could not load.')}
        </ErrorLine>
      ) : (
        children
      )}
    </Frame>
  );
}
