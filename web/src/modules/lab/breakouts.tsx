import { useState } from 'react';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Skeleton } from '@/components/ui/skeleton';
import { Label } from '@/components/ui/label';
import { Scatter } from '@/components/ui/scatter';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Muted } from '@/components/ui/typography';
import type { BreakoutsView } from './api';
import { LabPage, NumStat } from './common';
import { LabLink, useLabNav } from './nav';
import { pageFilters, type LabSearch } from './search';
import { notConfigured, NotConfiguredNote } from './sections';

const QUADRANTS = [
  { id: 'loyal', label: 'Loyal' },
  { id: 'ideal', label: 'Ideal' },
  { id: 'dud', label: 'Dud' },
  { id: 'clickbait', label: 'Clickbait' },
];

/** Breakouts (W10-16, §5.4.2): the filter bar with the creator chip, the Field 480 tall, the card grid 4 across. */
function Breakouts({ v, more }: { v: BreakoutsView; more: () => void }) {
  const { go } = useLabNav();
  const f = v.filters;
  const set = (patch: Partial<LabSearch>) => go(patch, { replace: true });
  const field = v.field;
  const fieldNc = notConfigured(v, 'field');
  const cardsNc = notConfigured(v, 'cards');
  return (
    <div className="lab-body" data-testid="lab-breakouts">
      <div data-layout="lab-breakouts.filters" className="flex flex-wrap items-center gap-3" data-testid="breakouts-filters">
        <Select items={[{ value: 'all', label: 'All platforms' }, ...v.platforms.map((p) => ({ value: p, label: p }))]} value={f.platform ?? 'all'} onValueChange={(x: unknown) => set({ platform: typeof x === 'string' && x !== 'all' ? x : undefined })}>
          <SelectTrigger aria-label="Platform" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All platforms</SelectItem>
            {v.platforms.map((p) => (
              <SelectItem key={p} value={p}>
                {p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select items={[{ value: 'all', label: 'All formats' }, ...v.formats.map((p) => ({ value: p, label: p }))]} value={f.format ?? 'all'} onValueChange={(x: unknown) => set({ format: typeof x === 'string' && x !== 'all' ? x : undefined })}>
          <SelectTrigger aria-label="Format" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All formats</SelectItem>
            {v.formats.map((p) => (
              <SelectItem key={p} value={p}>
                {p}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ToggleGroup value={f.quadrant ? [f.quadrant] : []} onValueChange={(x: string[]) => set({ quadrant: x[0] })} aria-label="Quadrant">
          {QUADRANTS.map((q) => (
            <ToggleGroupItem key={q.id} value={q.id}>
              {q.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <ToggleGroup value={[String(f.days)]} onValueChange={(x: string[]) => x[0] && set({ days: Number(x[0]) as 7 | 30 | 90 })} aria-label="Days">
          {['7', '30', '90'].map((d) => (
            <ToggleGroupItem key={d} value={d}>{`${d} days`}</ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Label className="flex items-center gap-2">
          <Switch data-testid="dual-high" checked={f.dual_high} onCheckedChange={(on: boolean) => set({ dual_high: on ? 1 : undefined })} />
          Dual-High only
        </Label>
        <Label className="flex items-center gap-2">
          <Switch checked={f.mine} onCheckedChange={(on: boolean) => set({ mine: on ? 1 : undefined })} />
          Mine only
        </Label>
        {v.creator ? (
          <Chip data-testid="creator-chip" pressed onRemove={() => set({ creator: undefined })} removeLabel={`Remove ${v.creator.handle}`}>
            {v.creator.handle}
          </Chip>
        ) : null}
        {v.dual_high_gate ? (
          <Badge data-testid="dual-high-gate" tone="warn">
            {`Dual-High: ${v.dual_high_gate}`}
          </Badge>
        ) : null}
      </div>
      <Card data-layout="lab-breakouts.field" data-testid="field" className="lab-field flex flex-col gap-3">
        <CardTitle>The Field</CardTitle>
        {fieldNc ? (
          <NotConfiguredNote slug={fieldNc} />
        ) : (
          <div className="lab-chart-box flex min-h-0 flex-1 flex-col gap-2" data-depends="apify">
            <Scatter
              label="Posts by depth and breakout ratio"
              xLabel={field.x_label}
              yLabel={field.y_label}
              height={340}
              points={field.points.map((p) => ({ id: p.post_id, label: p.label, x: p.x, y: p.y, group: p.owned ? 'owned' : 'tracked', ringed: p.dual_high }))}
              groups={[
                { id: 'tracked', label: 'Tracked' },
                { id: 'owned', label: 'Yours' },
              ]}
              ringLabel="Dual-High"
              quadrants={field.x_split !== null && field.y_split !== null ? { x: field.x_split, y: field.y_split, labels: { topLeft: 'Clickbait', topRight: 'Ideal', bottomLeft: 'Dud', bottomRight: 'Loyal' } } : undefined}
              onSelect={(p) => go({ post: p.id })}
              state={field.n === 0 ? 'empty' : 'ready'}
            />
            {field.not_drawn_text ? (
              <Muted data-testid="field-not-drawn">{field.not_drawn_text}</Muted>
            ) : null}
          </div>
        )}
      </Card>
      <div data-layout="lab-breakouts.cards" className="flex flex-col gap-3">
        {cardsNc ? (
          <Card>
            <NotConfiguredNote slug={cardsNc} />
          </Card>
        ) : (
          <div className="lab-cards4" data-testid="breakout-cards" data-depends="apify">
            {v.cards.map((c) => (
              <LabLink key={c.id} patch={{ post: c.id }} data-testid="breakout-card" className="block">
                <Card padding="sm" className="h-full">
                  <AspectRatio ratio={9 / 16} className="max-h-40 overflow-hidden rounded-md">
                    {c.thumb_url ? <img src={c.thumb_url} alt="" className="size-full object-cover" /> : null}
                  </AspectRatio>
                  <div className="flex flex-col gap-1 pt-2">
                    <span className="truncate text-cap text-g-muted">{c.creator}</span>
                    <Tooltip>
                      {/* One name per card (creator, ratio, the post's opening words), so each tooltip trigger is its own control. */}
                      <TooltipTrigger render={<div aria-label={`${c.creator}, ${c.ratio.text} against their normal: ${c.caption.slice(0, 32)}`} />}>
                        <NumStat label="Against their normal" num={c.ratio} source="Content Lab measures" />
                      </TooltipTrigger>
                      <TooltipContent>{c.interval_text ?? c.ratio.text}</TooltipContent>
                    </Tooltip>
                    <div className="flex flex-wrap gap-1">
                      {c.dual_high ? <Badge size="xs" tone="accent">Dual-High</Badge> : null}
                      {c.owned ? <Badge size="xs">Yours</Badge> : null}
                      {c.volatility_class ? <Badge size="xs" variant="outline">{c.volatility_class}</Badge> : null}
                    </div>
                  </div>
                </Card>
              </LabLink>
            ))}
          </div>
        )}
        {/* W11-25 (master §3.3): the empty line sits in a card, so the cards region keeps its place. */}
        {!cardsNc && v.cards.length === 0 ? (
          <Card>
            <Muted>No posts match these filters.</Muted>
          </Card>
        ) : null}
        {v.next_cursor ? (
          <Button variant="outline" className="self-center" onClick={more}>
            Show more
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function BreakoutsSkeleton() {
  return (
    <div className="lab-body">
      <Skeleton className="h-9 w-full" />
      <Skeleton shape="card" className="lab-field" />
      <div className="lab-cards4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} shape="card" className="h-64" />
        ))}
      </div>
    </div>
  );
}

export function BreakoutsScreen({ search }: { search: LabSearch }) {
  const [limit, setLimit] = useState(24);
  const filters = { ...pageFilters(search, ['platform', 'format', 'quadrant', 'days', 'dual_high', 'mine', 'creator']), limit: String(limit) };
  return (
    <LabPage name="breakouts" filters={filters} title="Content Lab: Breakouts" skeleton={<BreakoutsSkeleton />} keepFor={['limit']}>
      {(v) => <Breakouts v={v} more={() => setLimit((l) => l + 24)} />}
    </LabPage>
  );
}
