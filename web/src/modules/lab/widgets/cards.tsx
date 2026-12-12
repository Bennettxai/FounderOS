import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { NarrativeCard } from '@/components/ui/narrative-card';
import { Network3D } from '@/components/ui/network-3d';
import { Scatter } from '@/components/ui/scatter';
import { Skeleton } from '@/components/ui/skeleton';
import { LabHref, useLabNav, useOpenHref } from '../nav';
import { NotConfiguredNote } from '../sections';
import { chartHref, chartProps, networkHref, networkProps, type ChartView, type NetworkView } from './model';
import { useWidgetMotion } from './motion';

/**
 * The two parity widgets' cards on Today's signature row (W10-04, W10-06),
 * 302 x 420 each on the kit's `NarrativeCard` (L-W10-3): the title top left,
 * the drawing in the body, the caption at the foot ("Brief" with the lead
 * finding; "Window" with Make this). The creator network is the kit's
 * `Network3D` (L-W10-1), the breakouts chart the kit's `Scatter` with the
 * L-W10-2 additions. Each drawing is the card's one tab stop, with its keys
 * and its summary as the accessible text; the props are the view model's
 * (model.ts).
 */

const CHART_H = 210;

function WidgetSkeleton({ layout, testid }: { layout: string; testid: string }) {
  return <Skeleton data-layout={layout} data-testid={testid} data-state="loading" shape="card" className="lab-widget" />;
}

/** The empty state inside a card: the view model's sentence and its next step. */
function EmptyBody({ text, action, testid }: { text: string; action: { label: string; href: string } | null | undefined; testid: string }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-body text-g-muted">{text}</p>
      {action ? (
        <LabHref href={action.href} className="w-fit text-cap text-g-accent-ink underline underline-offset-[3px]" data-testid={testid}>
          {action.label}
        </LabHref>
      ) : null}
    </div>
  );
}

export function NetworkCard({ v, loading, ncSlug }: { v: NetworkView | null; loading?: boolean; ncSlug?: string | null }) {
  const open = useOpenHref();
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const motion = useWidgetMotion(stage);
  const props = useMemo(() => (v ? networkProps(v) : null), [v]);
  if (loading || !v || !props) return <WidgetSkeleton layout="lab-top.network" testid="network-card" />;
  return (
    <NarrativeCard
      data-layout="lab-top.network"
      data-testid="network-card"
      data-state={v.state}
      data-depends="apify"
      className="lab-widget"
      title={v.label}
      tag="Brief"
      caption={
        v.brief_finding ? (
          <a href={v.brief_finding.href} className="text-g-ink underline underline-offset-[3px]" data-testid="network-brief">
            {v.brief_finding.text}
          </a>
        ) : (
          <span>No brief yet.</span>
        )
      }
    >
      {v.state === 'not_configured' ? (
        <NotConfiguredNote slug={ncSlug ?? 'apify'} />
      ) : v.state === 'empty' ? (
        <EmptyBody text={v.summary} action={v.action} testid="network-action" />
      ) : (
        // CR21 reads this card's box (today.tsx); the stage's own flags (hover, focus, offscreen, a hidden tab, reduced motion) hold the kit's loop
        <div ref={setStage} data-testid="network-stage" data-turning={motion.turning ? 'true' : 'false'} className="lab-network-stage">
          <Network3D
            data-testid="network-slot"
            className="absolute inset-0 min-h-0"
            {...props}
            paused={!motion.turning}
            describe={(n) => n.title ?? n.label}
            onSelect={(n) => {
              const href = networkHref(v, n.id);
              if (href) open(href);
            }}
          />
        </div>
      )}
    </NarrativeCard>
  );
}

export function BreakoutsCard({ v, loading, ncSlug }: { v: ChartView | null; loading?: boolean; ncSlug?: string | null }) {
  const open = useOpenHref();
  const { go } = useLabNav();
  const props = useMemo(() => (v ? chartProps(v) : null), [v]);
  if (loading || !v || !props) return <WidgetSkeleton layout="lab-top.breakouts" testid="chart-card" />;
  return (
    <NarrativeCard
      data-layout="lab-top.breakouts"
      data-testid="chart-card"
      data-state={v.state}
      data-depends="apify"
      className="lab-widget"
      title={v.label}
      tag="Window"
      caption={
        v.window ? (
          <LabHref href={v.window.href} className="text-g-ink underline underline-offset-[3px]" data-testid="window-link">
            {`${v.window.name}, closes in ${v.window.closes_in}. ${v.window.angle_copy}`}
          </LabHref>
        ) : (
          <span data-testid="no-window">No launch window is open.</span>
        )
      }
      link={
        v.window ? (
          <Button size="sm" variant="primary" className="self-start" data-testid="make-this" onClick={() => go({ event: v.window!.event_id })}>
            Make this
          </Button>
        ) : undefined
      }
    >
      {v.state === 'not_configured' ? (
        <NotConfiguredNote slug={ncSlug ?? 'apify'} />
      ) : v.state === 'empty' ? (
        <EmptyBody text={v.summary} action={v.action} testid="chart-action" />
      ) : (
        <div data-testid="chart-slot" className="lab-chart-box lab-chart-stage">
          <Scatter
            {...props}
            xLabel="Age"
            yLabel="Multiple of normal"
            xFormat={(x) => `${Math.abs(x)}d`}
            yFormat={(y) => `${y}x`}
            height={CHART_H}
            onSelect={(p) => {
              const href = chartHref(v, p.id);
              if (href) open(href);
            }}
          />
          {v.not_drawn_text ? <p className="m-0 mt-1.5 text-faint text-g-muted">{v.not_drawn_text}</p> : null}
        </div>
      )}
    </NarrativeCard>
  );
}
