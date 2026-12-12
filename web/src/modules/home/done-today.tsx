import { Badge } from '@/components/ui/badge';
import { BigNumber } from '@/components/ui/big-number';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import type { DoneRow, HomePayload } from './api';
import { SectionCard, useHrefNav } from './section-card';

const KIND: Record<DoneRow['kind'], string> = { task: 'Task', run: 'Agent run', render: 'Render' };

/** Done today (§3.2): finished since local midnight in the workspace timezone. */
export function DoneTodayCard({ section }: { section: HomePayload['sections']['done_today'] | undefined }) {
  const nav = useHrefNav();
  const d = section?.data;
  return (
    <SectionCard
      name="done_today"
      title="Done today"
      section={section}
      description={d?.caption || undefined}
      action={d && d.count ? <BigNumber value={d.count} size="section" aria-label={`${d.count} finished today`} /> : undefined}
    >
      {d && d.rows.length ? (
        <>
          <ItemGroup data-testid="done-today-rows">
            {d.rows.map((r) => (
              <Item key={`${r.kind}:${r.id}`} size="sm" href={r.href ?? undefined} onClick={r.href ? nav(r.href) : undefined} data-row={r.id}>
                <ItemContent>
                  <ItemTitle>{r.title}</ItemTitle>
                  <ItemDescription>
                    {KIND[r.kind]} · {r.age}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Badge tone={r.ok ? 'ok' : 'err'} size="xs">
                    {r.ok ? 'Done' : 'Failed'}
                  </Badge>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
          {d.failed ? (
            <Badge tone="err" variant="outline" className="w-fit" data-testid="done-failed">
              {d.failed} failed
            </Badge>
          ) : null}
        </>
      ) : (
        <Empty inline>
          <EmptyHeader>
            <EmptyDescription>Nothing finished yet today.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </SectionCard>
  );
}
