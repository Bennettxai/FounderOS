import * as React from 'react';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchHome, type HomePayload, type SectionName } from '@/modules/home/api';
import { HomeContext } from '@/modules/home/section-card';
import { ByCategoryCard, Heroes, InboundCard, Kpis } from '@/modules/home/business';
import { ChecklistCard } from '@/modules/home/checklist';
import { ComputersCard } from '@/modules/home/computers';
import { DoneTodayCard } from '@/modules/home/done-today';
import { AudienceCard, BrainCard } from '@/modules/home/knowledge';
import { OutputsCard } from '@/modules/home/outputs';
import { SpendCard } from '@/modules/home/spend';
import { HomeUsageCard } from '@/modules/home/usage-card';
import { sectionOf } from './map';

/**
 * Home's 12 widgets as canvas widget bodies (P-apps.md §8, D49). C draws the
 * frame and its title (CR42); each body is the Home card with
 * variant="widget" and reads exactly one section: GET
 * /api/v1/fos/home?sections=<name>. A section the API omits for this
 * member's role says "Not available for your role"; a section that isn't set
 * up keeps the card's own Not configured state with its Set up link.
 */

export const widgetQuery = (section: SectionName) =>
  queryOptions({
    queryKey: ['home', 'widget', section] as const,
    queryFn: () => fetchHome({ sections: [section] }),
    staleTime: 15_000,
  });

function Body({ section, payload }: { section: SectionName; payload: HomePayload }) {
  const s = payload.sections;
  switch (section) {
    case 'done_today':
      return <DoneTodayCard section={s.done_today} />;
    case 'spend':
      return <SpendCard section={s.spend} />;
    case 'computers':
      return <ComputersCard section={s.computers} />;
    case 'outputs':
      return <OutputsCard section={s.outputs} />;
    case 'checklist':
      return <ChecklistCard section={s.checklist} />;
    case 'revenue':
      return <Heroes s={{ revenue: s.revenue } as HomePayload['sections']} loading={false} />;
    case 'kpis':
      return <Kpis section={s.kpis} />;
    case 'inbound':
      return <InboundCard section={s.inbound} />;
    case 'by_category':
      return <ByCategoryCard section={s.by_category} />;
    case 'brain':
      return <BrainCard section={s.brain} />;
    case 'audience':
      return <AudienceCard section={s.audience} />;
    case 'usage':
      return <HomeUsageCard section={s.usage} />;
    default:
      return null;
  }
}

const CTX = { sample: false, onSelect: () => undefined, variant: 'widget' as const };

/** One Home widget's body, by its key (`home.spend`). */
export function HomeWidget({ widgetKey }: { widgetKey: string }) {
  const section = sectionOf(widgetKey);
  const q = useQuery({ ...widgetQuery(section ?? 'spend'), enabled: section !== null });
  if (!section) {
    return (
      <Empty data-testid="widget-unknown">
        <EmptyHeader>
          <EmptyTitle>Not available yet</EmptyTitle>
          <EmptyDescription>This widget isn't part of this version.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  let body: React.ReactNode;
  if (q.isError) {
    body = (
      <ErrorLine
        action={
          <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
            Retry
          </Button>
        }
      >
        {q.error.message}
      </ErrorLine>
    );
  } else if (!q.data) {
    body = (
      <div className="flex flex-col gap-2" aria-busy data-testid="widget-skeleton">
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
        <Skeleton className="h-9 w-2/3" />
      </div>
    );
  } else if (q.data.sections[section] === undefined) {
    // The server leaves out what this member's role can't see; the checklist goes once it's done.
    body =
      section === 'checklist' ? (
        <Empty data-testid="widget-done">
          <EmptyHeader>
            <EmptyTitle>Your workspace is set up</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <Empty data-testid="widget-not-for-role">
          <EmptyHeader>
            <EmptyTitle>Not available for your role</EmptyTitle>
          </EmptyHeader>
        </Empty>
      );
  } else {
    body = <Body section={section} payload={q.data} />;
  }
  return (
    <HomeContext.Provider value={CTX}>
      <div className="fos-home-widget flex h-full min-h-0 flex-col overflow-auto p-3" data-home-widget={widgetKey} data-section-widget={section}>
        {body}
      </div>
    </HomeContext.Provider>
  );
}
