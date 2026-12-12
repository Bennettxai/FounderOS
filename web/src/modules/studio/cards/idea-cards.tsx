import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { againIdea, captureIdea, mergeIdea, studioKeys, type Idea, type LooksLike } from '../api';
import { messageOf } from '../states';
import { asArray, type CardJson } from './shared';

function ideaLine(it: Idea): string {
  return [it.pillar, it.day ? `on ${it.day}` : 'unscheduled', it.made ? 'made' : null, it.used_count ? `used ${it.used_count}×` : null].filter(Boolean).join(' · ');
}

/** One idea (W09-08): title, tags, pillar, day, made count, Open and Make again; a duplicate offers Open, Merge, Keep both. */
export function IdeaCard({ card }: { card: CardJson }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const it = card.idea as Idea | undefined;
  const looks = asArray<LooksLike>(card.looks_like);
  const [busy, setBusy] = React.useState(false);
  if (!it) return <Muted>That idea no longer exists.</Muted>;
  const open = () => void navigate({ to: '/studio/calendar', search: { idea: it.id } as never });
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast({ title: done, tone: 'ok' });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  const title = typeof card.title === 'string' ? card.title : it.title;
  return (
    <Card padding="sm" className="flex flex-col gap-2" data-testid="idea-card" data-idea={it.id} data-duplicate={card.duplicate ? '' : undefined}>
      {card.duplicate ? <span className="text-[13px] text-g-ink">You already have this one.</span> : null}
      <span className="text-[13px] font-medium text-g-ink">{it.title}</span>
      <Muted>{ideaLine(it)}</Muted>
      {it.tags.length ? (
        <div className="flex flex-wrap gap-1">
          {it.tags.map((t) => (
            <Badge key={t} size="xs" variant="outline">
              {t}
            </Badge>
          ))}
        </div>
      ) : null}
      {looks.length ? (
        <div className="flex flex-wrap items-center gap-1" data-testid="looks-like">
          <Muted>Looks like</Muted>
          {looks.map((l) => (
            <Chip key={l.id} size="compact" onClick={() => void navigate({ to: '/studio/calendar', search: { idea: l.id } as never })}>
              {l.title}
            </Chip>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="ghost" onClick={open}>
          Open
        </Button>
        {card.duplicate ? (
          <>
            <Button size="sm" variant="ghost" busy={busy} onClick={() => void run(() => captureIdea({ title, keep_both: true }).then((r) => mergeIdea(r.idea.id, it.id)), 'Merged')}>
              Merge
            </Button>
            <Button size="sm" variant="ghost" busy={busy} onClick={() => void run(() => captureIdea({ title, keep_both: true }), 'Kept both')}>
              Keep both
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" busy={busy} onClick={() => void run(() => againIdea(it.id), 'A new idea from this one')}>
            Make again
          </Button>
        )}
      </div>
    </Card>
  );
}

/** Up to 12 ideas (W09-08) with the filter as chips and the index that answered. */
export function IdeaListCard({ card }: { card: CardJson }) {
  const navigate = useNavigate();
  const items = asArray<Idea>(card.items).slice(0, 12);
  const filter = (card.filter && typeof card.filter === 'object' ? card.filter : {}) as Record<string, unknown>;
  const chips = Object.entries(filter).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length));
  const oe = card.oe as { state?: string } | null | undefined;
  return (
    <div className="flex flex-col gap-2" data-testid="idea-list-card">
      <div className="flex flex-wrap items-center gap-1">
        {chips.map(([k, v]) => (
          <Chip key={k} size="compact" pressed>
            {k}: {Array.isArray(v) ? v.join(', ') : String(v)}
          </Chip>
        ))}
        <Badge size="xs" variant="outline" data-testid="idea-index">
          {card.index === 'postgres+optimal_engine' ? 'Keyword and semantic' : 'Keyword'}
        </Badge>
        {oe?.state === 'not_configured' ? <Muted>OptimalEngine is not set up</Muted> : null}
      </div>
      {items.length ? (
        <ItemGroup divided>
          {items.map((it) => (
            <Item key={it.id} size="sm" data-testid="idea-row">
              <ItemContent>
                <ItemTitle>{it.title}</ItemTitle>
                <ItemDescription>{ideaLine(it) || 'No day yet'}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button size="sm" variant="ghost" onClick={() => void navigate({ to: '/studio/calendar', search: { idea: it.id } as never })}>
                  Open
                </Button>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Muted>No ideas match.</Muted>
      )}
    </div>
  );
}
