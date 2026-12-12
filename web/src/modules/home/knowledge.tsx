import { DotNumber } from '@/components/ui/dot-number';
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Progress } from '@/components/ui/progress';
import { Sparkline } from '@/components/ui/sparkline';
import { Muted } from '@/components/ui/typography';
import type { HomePayload } from './api';
import { SectionCard } from './section-card';

/**
 * W04 §3.5: Brain freshness (how recently the brain's pages changed, as
 * GladOS bands them) and Audience (one row per owned account).
 */

type Sections = HomePayload['sections'];

const BANDS = [
  { id: 'fresh', label: 'Fresh', hint: 'changed in the last 30 days' },
  { id: 'aging', label: 'Aging', hint: 'changed 31 to 89 days ago' },
  { id: 'stale', label: 'Stale', hint: 'untouched for 90 days or more' },
] as const;

export function BrainCard({ section }: { section: Sections['brain'] | undefined }) {
  const d = section?.data;
  const pct = d?.fresh_pct ?? null;
  return (
    <SectionCard
      name="brain"
      title="Brain freshness"
      section={section}
      data-layout="home.brain"
      data-region="home.brain"
      data-depends={section?.state === 'not_configured' ? section.setup?.slug : undefined}
    >
      {section?.state === 'not_configured' ? (
        <Empty kind="unconfigured" inline setupHref={section.setup?.href} setupHint="Freshness needs the brain (OptimalEngine).">
          <EmptyHeader>
            <EmptyTitle>Brain not connected</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-end gap-2">
            <DotNumber value={pct === null ? null : `${Math.round(pct)}%`} size={4} label="Fresh" />
            <Muted className="text-cap">fresh</Muted>
          </div>
          <Progress value={pct ?? 0} label="Share of pages that are fresh" size="sm" />
          <ItemGroup>
            {BANDS.map((b) => {
              const v = d?.[b.id] ?? null;
              return (
                <Item key={b.id} size="sm" data-band={b.id}>
                  <ItemContent>
                    <ItemTitle>{b.label}</ItemTitle>
                    <ItemDescription>{b.hint}</ItemDescription>
                  </ItemContent>
                  <span className="tabular-nums text-body">{v === null ? <Muted>Not read</Muted> : v.toLocaleString('en-US')}</span>
                </Item>
              );
            })}
          </ItemGroup>
        </div>
      )}
    </SectionCard>
  );
}

export function AudienceCard({ section }: { section: Sections['audience'] | undefined }) {
  const rows = section?.data?.rows ?? [];
  return (
    <SectionCard
      name="audience"
      title="Audience"
      section={section}
      data-layout="home.audience"
      data-region="home.audience"
      data-depends={section?.state === 'not_configured' ? section.setup?.slug : undefined}
    >
      {section?.state === 'not_configured' ? (
        <Empty kind="unconfigured" inline setupHref={section.setup?.href} setupHint="Followers come from Content Lab's owned accounts.">
          <EmptyHeader>
            <EmptyTitle>No audience history yet</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : rows.length ? (
        <ItemGroup divided>
          {rows.map((r) => (
            <Item key={`${r.platform}:${r.handle}`} data-platform={r.platform}>
              <ItemContent>
                <ItemTitle>{r.handle}</ItemTitle>
                <ItemDescription>{r.platform}</ItemDescription>
              </ItemContent>
              {r.series.some((v) => v !== null) ? <Sparkline values={r.series} label={`${r.handle} followers, last 30 days`} width={64} height={22} /> : null}
              <span className="tabular-nums text-body">{r.followers === null ? <Muted>Not read</Muted> : r.followers.toLocaleString('en-US')}</span>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Muted>No owned accounts yet.</Muted>
      )}
    </SectionCard>
  );
}
