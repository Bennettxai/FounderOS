import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card } from '@/components/ui/card';
import { ErrorLine } from '@/components/ui/error-line';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Stat } from '@/components/ui/stat';
import { useScreenContext } from '@/modules/agents/public';
import { clean, pageQuery, type LabError, type Num, type PageFilters, type PageName, type PageViews } from './api';
import { useFrame } from './frame';

/** A Num's text as the server wrote it, marked for the n-gate check: data-num="none" when there is no value. */
export function NumText({ num, ...props }: { num: Num } & Omit<React.ComponentProps<'span'>, 'children'>) {
  return (
    <span data-num={num.value === null ? 'none' : 'set'} {...props}>
      {num.text}
    </span>
  );
}

/** A Stat over a Num: the figure when there is one, else the absent mark with the server's "not enough yet" beside it. */
export function NumStat({ label, num, source, ...props }: { label: React.ReactNode; num: Num; source: string } & Omit<React.ComponentProps<'div'>, 'children'>) {
  return num.value === null ? <Stat label={label} value={null} delta={<NumText num={num} className="text-cap text-g-muted" />} source={source} {...props} /> : <Stat label={label} value={num.text} source={source} {...props} />;
}

/** The view's screen context (§7.5): route, ids, summary from the fork. */
export function useLabContext(ctx: { route: string; ids: string[]; summary: string } | undefined, title: string) {
  useScreenContext({ title, summary: ctx?.summary ?? '', selectedIds: ctx?.ids ?? [] }, ctx?.route);
}

/** A page-shaped skeleton while the view loads, so nothing jumps when it lands (W10-26). */
export function PageSkeleton({ children }: { children?: React.ReactNode }) {
  return (
    <div data-testid="lab-loading" data-state="loading" className="flex flex-col gap-6">
      {children ?? (
        <>
          <div className="lab-two">
            <Skeleton className="h-44" />
            <Skeleton className="h-44" />
          </div>
          <Skeleton className="h-64" />
        </>
      )}
    </div>
  );
}

/**
 * Loads one page view model and hands its frame to the layout. The page always
 * renders its own regions (W10-21): without the service or the Apify key Go
 * answers the page shell, whose sections each say Not configured in their own
 * card (sections.tsx), so the layout is kept. Loading shows the page's own
 * skeleton; a real error (502 from the fork) shows the error line with Retry.
 */
export function LabPage<P extends PageName>({
  name,
  filters,
  title,
  skeleton,
  children,
  keepFor,
}: {
  name: P;
  filters: PageFilters;
  title: string;
  skeleton?: React.ReactNode;
  children: (v: PageViews[P]) => React.ReactNode;
  /** Filters (e.g. `limit`) whose change keeps the page on screen while the next answer loads, instead of the skeleton. */
  keepFor?: readonly string[];
}) {
  const others = (f: PageFilters | undefined) => (keepFor && f ? JSON.stringify(Object.entries(f).filter(([k]) => !keepFor.includes(k)).sort()) : null);
  const q = useQuery({
    ...pageQuery(name, filters),
    // W03-12: a Show more that swapped the page for its skeleton collapsed the document and threw the scroll
    // position to the top and back; growing the list keeps what is there until the longer list arrives.
    placeholderData: (prev, prevQuery) => {
      const was = (prevQuery?.queryKey as readonly unknown[] | undefined)?.[3] as PageFilters | undefined;
      return keepFor && prev && was && others(was) === others(clean(filters)) ? prev : undefined;
    },
  });
  useFrame(q.data?.frame);
  useLabContext(q.data?.context, title);
  if (q.isPending) return <PageSkeleton>{skeleton}</PageSkeleton>;
  if (q.isError) {
    const e = q.error as LabError;
    return (
      <Card data-testid="lab-error">
        <ErrorLine live action={<Button size="sm" variant="outline" onClick={() => void q.refetch()}>Retry</Button>}>
          {e.message}
        </ErrorLine>
      </Card>
    );
  }
  return <>{children(q.data)}</>;
}
