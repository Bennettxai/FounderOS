import { Link } from '@tanstack/react-router';
import { Badge } from '@/components/ui/badge';
import { BigNumber } from '@/components/ui/big-number';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { SetupLink } from '@/modules/connections/public';
import type { ComputerRow, HomePayload } from './api';
import { dollars, machineKind, rate, runningFor } from './model';
import { SAMPLE_REASON, SectionCard, useHome, useHrefNav } from './section-card';

function rowDetail(c: ComputerRow): string {
  return [c.size, rate(c.cost_per_hour_cents), `running for ${runningFor(c.running_since)}`, c.assigned_to ? `for ${c.assigned_to.name}` : null].filter(Boolean).join(' · ');
}

/** Computers running (§3.2): each running machine with its rate, and the per-hour total over known rates. */
export function ComputersCard({ section }: { section: HomePayload['sections']['computers'] | undefined }) {
  const { sample } = useHome();
  const nav = useHrefNav();
  const d = section?.data;
  const n = d?.rows.length ?? 0;
  const description =
    d && n
      ? [d.per_hour_cents === null ? 'No known rate' : `${dollars(d.per_hour_cents)} an hour`, d.without_rate ? `${d.without_rate} without a rate` : null].filter(Boolean).join(' · ')
      : undefined;
  return (
    <SectionCard
      name="computers"
      title="Computers running"
      section={section}
      description={description}
      action={section?.state === 'ready' && n ? <BigNumber value={n} size="section" aria-label={`${n} computers running`} /> : undefined}
    >
      {section?.state === 'not_configured' ? (
        <Empty kind="unconfigured" inline data-depends="miosa">
          <EmptyHeader>
            <Badge variant="outline" size="sm">
              Not configured
            </Badge>
            <EmptyTitle>Cloud computers aren't set up</EmptyTitle>
            <EmptyDescription>Connect FounderOS Compute to make cloud computers, or register your own Mac.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="flex flex-wrap justify-center gap-2">
            <SetupLink slug="miosa" returnTo="/" />
            <Button size="sm" variant="ghost" render={<Link to="/compute" search={{ add: 'mac' }} />} nativeButton={false}>
              Register your Mac
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          {n ? (
            <ItemGroup divided data-testid="computer-rows">
              {d!.rows.map((c) => (
                <Item key={c.id} size="sm" href={c.href ?? undefined} onClick={c.href ? nav(c.href) : undefined} data-row={c.id}>
                  <ItemContent>
                    <ItemTitle className="flex flex-wrap items-center gap-1.5">
                      {c.name}
                      <Badge size="xs" variant="outline">
                        {machineKind(c.kind)}
                      </Badge>
                      <Badge size="xs" tone="ok" dot>
                        Running
                      </Badge>
                    </ItemTitle>
                    <ItemDescription>{rowDetail(c)}</ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          ) : (
            <Empty inline>
              <EmptyHeader>
                <EmptyDescription>No computers running.</EmptyDescription>
              </EmptyHeader>
              <Button size="sm" variant="outline" disabled={sample} disabledReason={sample ? SAMPLE_REASON : undefined} render={<Link to="/compute" search={{ make: 1 }} />} nativeButton={false}>
                Make a computer
              </Button>
            </Empty>
          )}
          {section?.setup ? (
            <ItemGroup data-depends="miosa">
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Cloud computers</ItemTitle>
                  <ItemDescription>Not set up</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <SetupLink slug="miosa" returnTo="/" />
                </ItemActions>
              </Item>
            </ItemGroup>
          ) : null}
        </>
      )}
    </SectionCard>
  );
}
