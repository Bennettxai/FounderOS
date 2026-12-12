import * as React from 'react';
import { ActivityGrid } from '@/components/ui/activity-grid';
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { ChartStateKind } from '@/components/ui/chart';
import { DotNumber } from '@/components/ui/dot-number';
import { Muted, Small } from '@/components/ui/typography';
import { cn } from '@/lib/utils';
import type { BurnYear } from './api';
import { activityDays, cellTitle, days, footnote, short, shortDate, WEEKS } from './model';

/**
 * The year grid (D13, D28) on the kit ActivityGrid (L-W04-1): 53
 * Monday-first weeks by 7 days of token burn. Usage draws it full width at
 * 17 px, Home compact at 10 px with the newest week in view. Unrecorded
 * days are hollow cells, a recorded quiet day is the faintest step, levels 1
 * to 4 are quartiles, days after today draw nothing.
 */

export type YearGridProps = {
  year: BurnYear | undefined;
  /** 17 on Usage, 10 on Home. */
  cell: 10 | 17;
  isError?: boolean;
  onRetry?: () => void;
  setupHref?: string;
  label?: string;
  /** Under the legend (Usage's footnote). */
  footer?: React.ReactNode;
};

const tokens = (v: number) => `${short(v)} tokens`;

/** The grid with its months, legend, sideways scroll and screen-reader table. */
export function YearGrid({ year, cell, isError, onRetry, setupHref, footer, label = 'Token burn per day, last 12 months' }: YearGridProps) {
  const grid = React.useMemo(() => (year ? activityDays(year) : []), [year]);
  // An all-unrecorded year is a hollow grid, never the chart's empty state.
  const state: ChartStateKind = isError ? 'error' : !year ? 'loading' : year.state === 'not_configured' ? 'unconfigured' : 'ready';
  return (
    <ActivityGrid
      days={grid}
      label={label}
      end={year?.end}
      weeks={WEEKS}
      cell={cell}
      locale="en-US"
      format={tokens}
      dayTitle={(d) => cellTitle(d.date, d.level === null ? null : (d.value ?? 0))}
      state={state}
      onRetry={onRetry}
      setupHref={setupHref}
      footer={footer}
      className={cn(
        // The kit's sr-only table is 367 rows tall; holding it here keeps it from stretching the page.
        'relative overflow-hidden',
        // Ready: the footnote and the legend share the row under the grid, as GladOS lays them.
        state === 'ready' && 'flex-row flex-wrap items-center [&>[data-slot=activity-grid-legend]]:order-last [&>[data-slot=activity-grid-legend]]:ms-auto [&>[data-slot=activity-grid-scroll]]:basis-full',
      )}
    />
  );
}

/** The dot-digit stats beside the grid (D28): no data reads as the absent mark, never 0. */
export function YearStats({ year, compact }: { year: BurnYear | undefined; compact?: boolean }) {
  const st = year?.stats;
  const none = !year || year.state === 'not_configured';
  const items: {
    id: string;
    label: string;
    value: string | null;
    unit?: string;
  }[] = [
    {
      id: 'last-year',
      label: 'Last year',
      value: none || st?.last_year_tokens == null ? null : short(st.last_year_tokens),
      unit: 'tokens',
    },
    {
      id: 'active',
      label: 'Active days',
      value: none ? null : String(st?.active_days ?? 0),
    },
    {
      id: 'streak',
      label: 'Current streak',
      value: none ? null : String(st?.current_streak ?? 0),
      unit: st?.current_streak === 1 ? 'day' : 'days',
    },
    {
      id: 'longest',
      label: 'Longest streak',
      value: none ? null : String(st?.longest_streak ?? 0),
      unit: st?.longest_streak === 1 ? 'day' : 'days',
    },
  ];
  if (!compact)
    items.push({
      id: 'busiest',
      label: 'Busiest day',
      value: none || !st?.busiest ? null : short(st.busiest.burn),
    });
  return (
    <dl className="m-0 flex flex-wrap gap-x-7 gap-y-2" data-testid="burn-stats">
      {items.map((it) => (
        <div key={it.id} className="flex min-w-0 flex-col gap-1" data-stat={it.id}>
          <dt>
            <Small className="text-g-muted">{it.label}</Small>
          </dt>
          <dd className="m-0 flex items-end gap-1.5">
            <DotNumber value={it.value} size={3} label={it.label} />
            {it.value !== null && it.id === 'busiest' && st?.busiest ? <Muted className="text-cap">{shortDate(st.busiest.day)}</Muted> : null}
            {it.value !== null && it.unit && it.id !== 'busiest' ? <Muted className="text-cap">{it.unit}</Muted> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Usage's Activity card: full width, 17 px cells, stats above, legend and footnote below. */
export function ActivityCard({ year, isError, onRetry, setupHref, className, ...props }: Omit<React.ComponentProps<typeof Card>, 'children'> & Omit<YearGridProps, 'cell' | 'footer'>) {
  return (
    <Card padding="md" className={cn('flex min-w-0 flex-col gap-3', className)} data-testid="burn-activity" {...props}>
      <CardHeader className="p-0">
        <CardTitle>Activity</CardTitle>
        <CardDescription>Token burn per day, all machines, last 12 months</CardDescription>
      </CardHeader>
      <YearStats year={year} />
      <YearGrid
        year={year}
        cell={17}
        isError={isError}
        onRetry={onRetry}
        setupHref={setupHref}
        footer={
          <Muted className="min-w-0 flex-1 text-cap" data-testid="burn-footnote">
            {year ? footnote(year) : 'Reading the year.'}
          </Muted>
        }
      />
    </Card>
  );
}

export { days as dayCount };

/** Home's header figure: "Last year" in dot digits. */
export function LastYear({ year }: { year: BurnYear | undefined }) {
  const v = !year || year.state === 'not_configured' || year.stats.last_year_tokens == null ? null : short(year.stats.last_year_tokens);
  return (
    <CardAction className="flex flex-col items-end gap-1">
      <Small className="text-g-muted">Last year</Small>
      <DotNumber value={v} size={3} label="Last year" />
    </CardAction>
  );
}
