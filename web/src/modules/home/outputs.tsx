import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty';
import { Stagger } from '@/components/ui/stagger';
import type { HomePayload, OutputRow } from './api';
import { SAMPLE_REASON, SectionCard, useHome, useHrefNav } from './section-card';

const MODULE: Record<string, string> = { studio: 'Studio', agents: 'Agents' };
/**
 * A signed thumbnail in a 16:9 well (a vertical render is letterboxed, so a
 * row of mixed outputs stays one height); a failed load drops the picture,
 * never the row.
 */
function Thumb({ o }: { o: OutputRow }) {
  const [failed, setFailed] = React.useState(false);
  return (
    <AspectRatio ratio={16 / 9} className="glass-well overflow-hidden rounded-input" data-thumb={o.thumb_url && !failed ? 'image' : 'none'} data-aspect={o.aspect}>
      {o.thumb_url && !failed ? <img src={o.thumb_url} alt="" loading="lazy" className={o.aspect === '16:9' ? 'size-full object-cover' : 'size-full object-contain'} onError={() => setFailed(true)} /> : null}
    </AspectRatio>
  );
}

/** Latest outputs (§3.2): up to 6 renders and deliverables, newest first. */
export function OutputsCard({ section, onHide }: { section: HomePayload['sections']['outputs'] | undefined; onHide?: () => void }) {
  const { sample } = useHome();
  const nav = useHrefNav();
  const rows = section?.data?.rows ?? [];
  return (
    <SectionCard
      name="outputs"
      title="Latest outputs"
      section={section}
      action={
        onHide ? (
          <Button size="sm" variant="ghost" onClick={onHide} disabled={sample} disabledReason={sample ? SAMPLE_REASON : undefined}>
            Hide
          </Button>
        ) : undefined
      }
    >
      {rows.length ? (
        <Stagger effect="pop" className="fos-home-outputs" data-testid="output-rows">
          {rows.map((o) => (
            <a key={`${o.kind}:${o.id}`} href={o.href ?? undefined} onClick={o.href ? nav(o.href) : undefined} data-row={o.id} className="group flex min-w-0 flex-col gap-1.5 rounded-input no-underline outline-none focus-visible:glass-focus">
              <Thumb key={o.thumb_url ?? 'none'} o={o} />
              <span className="truncate text-[13px] text-g-ink">{o.title}</span>
              <span className="flex flex-wrap items-center gap-1">
                <Badge size="xs" variant="outline">
                  {MODULE[o.module] ?? o.module}
                </Badge>
                <Badge size="xs">{o.status}</Badge>
                <span className="text-faint text-g-muted">{o.age}</span>
              </span>
            </a>
          ))}
        </Stagger>
      ) : (
        <Empty inline>
          <EmptyHeader>
            <EmptyDescription>No renders or deliverables yet.</EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" render={<Link to="/studio" />} nativeButton={false}>
            Start an edit
          </Button>
        </Empty>
      )}
    </SectionCard>
  );
}
