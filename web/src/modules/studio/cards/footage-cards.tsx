import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Paperclip, Play } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Muted } from '@/components/ui/typography';
import { shotQuery, type PhotoHit, type ShotHit } from '../api';
import { clock } from '../model';
import { StudioPlayer } from '../player';
import { Poster, asArray, useCardHost, type CardJson } from './shared';

/** A shot card's row: search hits come flat, studio_get_shot sends {ref, snapshot}. */
function hitsOf(card: CardJson): ShotHit[] {
  return asArray<Record<string, unknown>>(card.items).map((it) => ('snapshot' in it && it.snapshot ? (it.snapshot as ShotHit) : (it as unknown as ShotHit)));
}

function ShotTile({ hit }: { hit: ShotHit }) {
  const host = useCardHost();
  const [playing, setPlaying] = React.useState(false);
  const detail = useQuery({ ...shotQuery(hit.shot_id), enabled: playing });
  const facets = [hit.time_of_day, hit.setting, ...(hit.tags?.shot_type ?? [])].filter(Boolean) as string[];
  const label = hit.caption || hit.filename;
  return (
    <Card padding="sm" className="flex flex-col gap-2" data-testid="shot-tile" data-shot={hit.shot_id} data-time-of-day={hit.time_of_day ?? ''} data-setting={hit.setting ?? ''}>
      {playing && detail.data?.clip_url ? (
        <StudioPlayer src={detail.data.clip_url} poster={hit.thumb_url} range={{ in: hit.t_in_ms, out: hit.t_out_ms }} seekTo={{ at: hit.t_in_ms, nonce: 1 }} label={label} compact autoPlay />
      ) : (
        <Poster poster={hit.thumb_url} ratio={16 / 9} label={label} />
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <span className="line-clamp-2 text-[13px] text-g-ink">{hit.caption ?? 'Not tagged yet'}</span>
        <Muted className="tabular-nums" data-testid="shot-times">
          {clock(hit.t_in_ms)} to {clock(hit.t_out_ms)}
          {hit.shoot_title ? ` · ${hit.shoot_title}` : ''}
        </Muted>
        {facets.length ? (
          <span className="flex flex-wrap gap-1">
            {facets.map((f) => (
              <Badge key={f} size="xs" variant="outline">
                {f}
              </Badge>
            ))}
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1">
        <Button size="icon-sm" variant="ghost" aria-label={`Play ${label} from ${clock(hit.t_in_ms)}`} onClick={() => setPlaying(true)} data-testid="shot-play">
          <Play />
        </Button>
        {detail.data?.clip_url ? (
          <Button size="icon-sm" variant="ghost" aria-label={`Download the source clip of ${label}`} render={<a href={detail.data.clip_url} download />}>
            <Download />
          </Button>
        ) : null}
        {host.attach ? (
          <Button size="sm" variant="ghost" onClick={() => host.attach?.({ ref: { kind: 'shot', id: hit.shot_id }, label: `${hit.shoot_title ?? hit.filename} ${clock(hit.t_in_ms)}` })} data-testid="shot-attach">
            <Paperclip /> Attach
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

export function ShotsCard({ card }: { card: CardJson }) {
  const hits = hitsOf(card);
  return (
    <div className="flex flex-col gap-2" data-testid="shots-card">
      {card.mode === 'keyword' ? (
        <Badge size="xs" variant="outline" className="self-start" data-testid="keyword-badge">
          Keyword search
        </Badge>
      ) : null}
      {hits.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {hits.map((h) => (
            <ShotTile key={h.shot_id} hit={h} />
          ))}
        </div>
      ) : (
        <Muted>No shots match</Muted>
      )}
    </div>
  );
}

export function PhotosCard({ card }: { card: CardJson }) {
  const items = asArray<PhotoHit>(card.items);
  if (!items.length) return <Muted>No photos match</Muted>;
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" data-testid="photos-card">
      {items.map((p) => (
        <Card key={p.photo_id} padding="sm" className="flex flex-col gap-1.5">
          <Poster poster={p.thumb_url} ratio={1} label={p.caption ?? 'Photo'} />
          <span className="line-clamp-2 text-faint text-g-muted">{p.caption ?? 'Not tagged yet'}</span>
          {p.thumb_url ? (
            <Button size="icon-sm" variant="ghost" aria-label={`Download ${p.caption ?? 'the photo'}`} render={<a href={p.thumb_url} download />}>
              <Download />
            </Button>
          ) : null}
        </Card>
      ))}
    </div>
  );
}
