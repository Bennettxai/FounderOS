import { Link } from '@tanstack/react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DotNumber } from '@/components/ui/dot-number';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { HeroCard } from '@/components/ui/hero-card';
import { RingGauge } from '@/components/ui/ring-gauge';
import { SampleBadge } from '@/components/ui/sample-badge';
import { ShareBar } from '@/components/ui/share-bar';
import { Stat } from '@/components/ui/stat';
import { Small } from '@/components/ui/typography';
import { setupHrefFor } from '@/modules/connections/public';
import type { HomePayload, SpendPeriod } from './api';
import { dollars, plural } from './model';
import { useHome, useRetry } from './section-card';

const BUDGET: Record<string, { label: string; tone: 'accent' | 'warn' | 'err' }> = {
  under: { label: 'Under', tone: 'accent' },
  alert: { label: 'Alert', tone: 'warn' },
  over: { label: 'Over', tone: 'err' },
  hard_stop: { label: 'Hard stop', tone: 'err' },
};

function Credits({ d }: { d: SpendPeriod }) {
  if (d.credits_state === 'not_configured') {
    return (
      <div data-depends="miosa">
        <Stat label="Cloud credits" value={null} source="from Cloud computers" state="unconfigured" missing="FounderOS Compute" setupHref={setupHrefFor('miosa')} />
      </div>
    );
  }
  if (d.credits_state === 'error') return <Stat label="Cloud credits" value={null} source="from Cloud computers" state="error" title={d.credits_error} />;
  const bal = d.credits?.balance ?? null;
  return <Stat label="Cloud credits" value={bal === null ? null : Math.round(bal).toLocaleString('en-US')} unit={bal === null ? undefined : 'credits'} source="from Cloud computers" />;
}

function Invoice({ d }: { d: SpendPeriod }) {
  if (d.billing_state === null) return null; // below admin: billing isn't shown
  if (d.billing_state === 'not_configured') {
    return (
      <div data-depends="stripe">
        <Stat label="Next invoice" value={null} source="from Stripe" state="unconfigured" missing="Stripe" setupHref={setupHrefFor('stripe')} />
      </div>
    );
  }
  if (d.billing_state === 'error') return <Stat label="Next invoice" value={null} source="from Stripe" state="error" title={d.billing_error} />;
  const c = d.billing?.next_invoice_cents ?? null;
  return <Stat label="Next invoice" value={c === null ? null : dollars(c)} source="from Stripe" />;
}

/** Spend this month (§3.2): known spend this budget period, the budget ring, the split by kind, credits and the next invoice. */
export function SpendCard({ section }: { section: HomePayload['sections']['spend'] | undefined }) {
  const { sample } = useHome();
  const { busy, retry } = useRetry('spend');
  const state = section?.state ?? 'loading';
  const d = section?.data;
  const label = (
    <span className="flex items-center gap-2">
      Spend this month
      {sample ? <SampleBadge /> : null}
    </span>
  );
  if (state === 'loading' || state === 'error' || state === 'timeout' || !d) {
    return (
      <HeroCard data-section="spend" data-state={state} label={label} value={null} state={state === 'loading' ? 'loading' : 'error'} className="fos-home-card">
        {state === 'error' || state === 'timeout' ? (
          <ErrorLine
            action={
              <Button size="sm" variant="ghost" busy={busy} onClick={retry}>
                Retry
              </Button>
            }
          >
            {state === 'timeout' ? 'Took too long.' : (section?.error?.message ?? 'Spend could not load.')}
          </ErrorLine>
        ) : null}
      </HeroCard>
    );
  }
  const known = d.known_cents;
  const total = known === null ? null : dollars(known);
  const caption = state === 'empty' ? 'No spend recorded this month' : d.unpriced_events ? `${plural(d.unpriced_events, 'event has', 'events have')} no price yet` : known === null ? 'Not reported' : 'Every event priced';
  const segments = d.by_kind.filter((k) => k.cents !== null && k.cents > 0).map((k) => ({ id: k.kind, label: k.label || k.kind, value: k.cents as number }));
  const b = d.budget;
  return (
    <HeroCard
      data-section="spend"
      data-state={state}
      label={label}
      value={total}
      figure={total === null ? undefined : <DotNumber value={total} size="auto" max={9} label="Spend this month" />}
      caption={caption}
      className="fos-home-card"
    >
      <div className="mt-4 flex w-full flex-col gap-4">
        {b ? (
          <div className="flex flex-wrap items-center gap-4" data-testid="spend-budget" data-budget-state={b.state}>
            <RingGauge
              size={112}
              label={`Budget · ${BUDGET[b.state]?.label ?? b.state}`}
              value={known === null ? null : known / 100}
              max={b.cap_cents / 100}
              reference={(b.cap_cents * b.alert_pct) / 10000}
              format={(v) => `$${Math.round(v)}`}
              tone={BUDGET[b.state]?.tone ?? 'accent'}
            />
            <div className="flex flex-col gap-1">
              <Badge className="w-fit" tone={BUDGET[b.state]?.tone === 'accent' ? 'neutral' : (BUDGET[b.state]?.tone ?? 'neutral')} size="sm" data-testid="spend-budget-badge">
                {BUDGET[b.state]?.label ?? b.state}
              </Badge>
              <Small>
                {dollars(b.cap_cents)} a month{b.hard_stop ? ' · stops paid actions at the cap' : ''}
              </Small>
            </div>
          </div>
        ) : (
          <Empty inline data-testid="spend-no-budget">
            <EmptyHeader>
              <EmptyDescription>No monthly budget</EmptyDescription>
            </EmptyHeader>
            <Button size="sm" variant="outline" render={<Link to="/usage/budgets" />} nativeButton={false}>
              Set a budget
            </Button>
          </Empty>
        )}
        {segments.length ? <ShareBar label="Spend by kind" segments={segments} /> : null}
        <div className="grid grid-cols-2 gap-4">
          <Credits d={d} />
          <Invoice d={d} />
        </div>
      </div>
    </HeroCard>
  );
}
