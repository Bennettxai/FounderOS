import * as React from 'react';
import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { SetupLink } from '@/modules/connections/public';
import { OE_SLUG, brainKeys, learnedQuery, retryIngest, type BrainState, type LearnedItem } from '../api';
import { agoWords } from '../ingest-log';

const STATUS = {
  sending: { label: 'Sending', tone: 'warn' as const },
  indexed: { label: 'Indexed', tone: 'ok' as const },
  failed: { label: 'Failed', tone: 'err' as const },
};

function Row({ item, department, onRetry, retrying }: { item: LearnedItem; department: string; onRetry: () => void; retrying: boolean }) {
  const st = STATUS[item.status];
  return (
    <Item size="sm" data-testid="brain-learned-item" data-status={item.status} data-source={item.source}>
      <ItemContent>
        <ItemTitle className="truncate">{item.title}</ItemTitle>
        <ItemDescription>
          {department} · {item.source === 'founderos' ? 'FounderOS' : 'Engine'} · {agoWords(item.learned_at)}
        </ItemDescription>
        {item.status === 'failed' ? <ErrorLine align="start">{item.error || 'The ingest failed without a reason from the engine.'}</ErrorLine> : null}
      </ItemContent>
      <ItemActions>
        <Badge tone={st.tone} dot={item.status !== 'indexed'}>
          {st.label}
        </Badge>
        {item.status === 'failed' && item.ingest_id ? (
          <Button size="sm" variant="ghost" busy={retrying} onClick={onRetry}>
            <RotateCw /> Retry
          </Button>
        ) : null}
      </ItemActions>
    </Item>
  );
}

/**
 * Recently learned (§7 row 2): the 20 newest items, then Show more (20 a
 * page): title, department or Unmapped, source (FounderOS or Engine), state
 * (sending, indexed, or failed with the real error and Retry), when. Filtered
 * to the focused department (W06-31). It keeps its layout when the brain is
 * empty or not set up (§3.3).
 */
export const LearnedSection = React.memo(function LearnedSection({ state, deptId, departments }: { state: BrainState | undefined; deptId: string | null; departments: Map<string, string> }) {
  const qc = useQueryClient();
  const enabled = !!state && state.state !== 'none';
  // The last list stays while a new filter loads, so the page below never jumps.
  const q = useInfiniteQuery({ ...learnedQuery(deptId), enabled, placeholderData: keepPreviousData });
  const retry = useMutation({
    mutationFn: (id: string) => retryIngest(id),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['brain', 'learned'] }).then(() => qc.invalidateQueries({ queryKey: brainKeys.ingests })),
  });
  const items = React.useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const name = (id: string | null) => (id ? (departments.get(id) ?? 'A department') : 'Unmapped');

  return (
    <div className="flex min-h-[220px] flex-col gap-3" data-testid="brain-learned" data-depends={OE_SLUG}>
      {!state ? (
        <Skeleton lines={4} />
      ) : state.state === 'none' ? (
        <div className="flex flex-wrap items-center gap-2" data-state="none">
          <Badge variant="outline">Not set up</Badge>
          <ItemDescription>What the brain learns shows here once OptimalEngine is set up.</ItemDescription>
          <SetupLink slug={OE_SLUG} hint="The brain is OptimalEngine, read through FounderOS." />
        </div>
      ) : q.isPending ? (
        <Skeleton lines={4} />
      ) : q.isError ? (
        <ErrorLine
          align="start"
          action={
            <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
              <RotateCw /> Retry
            </Button>
          }
        >
          {q.error instanceof Error ? q.error.message : 'Recently learned could not load.'}
        </ErrorLine>
      ) : items.length ? (
        <>
          <ItemGroup aria-label="Recently learned" data-testid="brain-learned-list">
            {items.map((it) => (
              <Row key={it.id} item={it} department={name(it.department_id)} retrying={retry.isPending && retry.variables === it.ingest_id} onRetry={() => it.ingest_id && retry.mutate(it.ingest_id)} />
            ))}
          </ItemGroup>
          {q.hasNextPage ? (
            <Button size="sm" variant="outline" className="self-start" busy={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()} data-testid="brain-learned-more">
              Show more
            </Button>
          ) : null}
        </>
      ) : (
        <Empty data-testid="brain-learned-empty">
          <EmptyHeader>
            <EmptyTitle>Nothing learned yet.</EmptyTitle>
            <EmptyDescription>{deptId ? `Nothing new in ${name(deptId)} yet.` : 'Add a file, some text or a website, and it shows here once the brain has it.'}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
});
