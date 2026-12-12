'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ABSENT } from '@/lib/format';
import { useInView } from '@/hooks/use-in-view';
import { useCountUp } from '@/hooks/use-count-up';
import { ChartContainer, ChartState, type ChartStateKind } from '@/components/ui/chart';

export type FunnelStage = {
  id: string;
  label: string;
  /** null is not recorded: no bar, a dash, and no conversion either side. Never 0. */
  count: number | null;
  /** The printed figure ("$12.4K"); default the formatted count. */
  display?: string;
  /** Conversion from the previous stage, 0..1. Omitted: computed from the counts. null: shown as a dash. */
  conversion?: number | null;
  /** Replaces the conversion figure, e.g. "low sample". It is never turned into a number. */
  conversionNote?: string;
  /** A line under the label. */
  sub?: string;
  /** A figure in another unit (revenue after counts): drawn without a bar, left out of the scale and of the conversions. */
  noBar?: boolean;
};

/**
 * Conversion from the previous stage for each stage: the first is null, and so is any step from a 0 or missing
 * count, and any step into or out of a `noBar` figure (another unit, such as revenue, never converts from a count).
 * A `conversion` the caller gives always wins.
 */
export function funnelConversions(stages: readonly Pick<FunnelStage, 'count' | 'conversion' | 'noBar'>[]): (number | null)[] {
  return stages.map((s, i) => {
    if (s.conversion !== undefined) return s.conversion;
    if (i === 0 || s.noBar || stages[i - 1].noBar) return null;
    const prev = stages[i - 1].count;
    return prev != null && prev > 0 && s.count != null ? s.count / prev : null;
  });
}

export type FunnelStepProps = {
  stages: readonly FunnelStage[];
  /** Accessible name, e.g. "Pipeline". */
  label: string;
  /** Bar area height in px (default 120). */
  height?: number;
  format?: (v: number) => string;
  formatConversion?: (v: number) => string;
  /** The worst step's conversion reads in warn (default on). */
  markWorst?: boolean;
  color?: string;
  onSelect?: (stage: FunnelStage, index: number) => void;
  selected?: string | null;
  /**
   * `columns` (L-W11-2): each stage a column with its big number and the conversion above a fully rounded bar,
   * dotted connectors from bar to bar, and the `leak` stage in the accent while the rest stay neutral.
   */
  layout?: 'bars' | 'columns';
  /** The stage that leaks most (index). Default in columns: the step with the lowest conversion. */
  leak?: number | null;
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

function Figure({ text, start }: { text: string; start: boolean }) {
  const shown = useCountUp(text, { start });
  return (
    <span aria-hidden className="text-body font-medium tabular-nums text-g-ink">
      {shown}
    </span>
  );
}

/**
 * Funnel Step (SPEC §14.2.12, GladOS GFunnelStep): stage bars with the count
 * above and the conversion from the previous stage between them; the worst
 * step reads in warn. Each stage is a list item that says its count and
 * conversion in words. Bars grow and counts roll up on first view.
 */
export function FunnelStep({
  stages,
  label,
  height = 120,
  format = (v) => v.toLocaleString('en-US'),
  formatConversion = (v) => `${Math.round(v * 100)} %`,
  markWorst = true,
  color = 'var(--g-accent)',
  onSelect,
  selected = null,
  layout = 'bars',
  leak,
  state = 'ready',
  onRetry,
  setupHref,
  emptyText,
  className,
}: FunnelStepProps) {
  const [ref, inView] = useInView<HTMLUListElement>();
  const conv = funnelConversions(stages);
  const max = Math.max(0, ...stages.map((s) => (s.noBar ? 0 : (s.count ?? 0))));
  const effective: ChartStateKind = state === 'ready' && (!stages.length || stages.every((s) => s.count == null)) ? 'empty' : state;
  const real = conv.map((c, i) => (c != null && !stages[i].conversionNote ? c : null));
  const worstVal = Math.min(...real.filter((c): c is number => c != null));
  const worst = markWorst && real.filter((c) => c != null).length > 1 ? real.indexOf(worstVal) : -1;
  const text = (s: FunnelStage) => (s.count == null ? 'Not recorded' : (s.display ?? format(s.count)));
  const convText = (i: number) => (stages[i].conversionNote ?? (conv[i] == null ? ABSENT : formatConversion(conv[i] as number)));
  // between a count and a figure in another unit there is no conversion to show, unless the caller gives one
  const hasChip = (i: number) => i > 0 && !(conv[i] == null && !stages[i].conversionNote && (stages[i].noBar || stages[i - 1].noBar));

  if (layout === 'columns') {
    const leakAt = leak !== undefined ? leak : worst >= 0 ? worst : null;
    const hOf = (s: FunnelStage) => (s.noBar || s.count == null || max === 0 ? 0 : Math.max(s.count > 0 ? 6 : 0, (s.count / max) * height));
    return (
      <ChartContainer label={label} className={className}>
        {effective !== 'ready' ? (
          <ChartState state={effective} height={height + 84} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
        ) : (
          <ul ref={ref} aria-label={label} data-layout="columns" className="m-0 flex list-none gap-0 p-0">
            {stages.map((s, i) => {
              const h = hOf(s);
              const prevH = i > 0 ? hOf(stages[i - 1]) : 0;
              const isLeak = i === leakAt;
              const name = `${s.label}: ${text(s)}${i > 0 ? `, ${stages[i].conversionNote ?? (conv[i] == null ? 'no conversion figure' : `${formatConversion(conv[i] as number)} from ${stages[i - 1].label}`)}` : ''}${isLeak ? ', the leak' : ''}`;
              const body = (
                <>
                  <span aria-hidden className="flex flex-col items-center gap-0.5">
                    {s.count == null ? <span className="text-title font-light text-g-muted">{ABSENT}</span> : <span className="text-title font-light tabular-nums text-g-ink">{text(s)}</span>}
                    <span data-slot="funnel-conversion" data-leak={isLeak || undefined} className={cn('text-faint tabular-nums', isLeak ? 'text-g-accent-ink' : 'text-g-muted')}>
                      {i > 0 ? convText(i) : ' '}
                    </span>
                  </span>
                  <span aria-hidden className="relative flex w-full items-end justify-center" style={{ height }}>
                    {i > 0 && h > 0 && prevH > 0 ? (
                      <svg data-slot="funnel-connector" className="pointer-events-none absolute top-0 h-full w-full overflow-visible" style={{ insetInlineStart: '-50%' }} viewBox={`0 0 100 ${height}`} preserveAspectRatio="none">
                        <line x1={22} x2={78} y1={height - prevH} y2={height - h} stroke="var(--g-muted)" strokeWidth={1.5} strokeDasharray="0.5 4" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                      </svg>
                    ) : null}
                    {h > 0 ? (
                      <span
                        data-slot="funnel-bar"
                        data-leak={isLeak || undefined}
                        className={cn('relative block w-[44%] rounded-[12px]', inView ? 'glass-grow-y' : 'scale-y-0', isLeak ? 'shadow-[0_0_18px_-6px_var(--gl-glow)]' : '')}
                        style={{ height: h, background: isLeak ? color : 'color-mix(in srgb, var(--g-ink) 22%, transparent)', ['--i' as string]: i }}
                      />
                    ) : (
                      <span className="absolute inset-x-[28%] bottom-0 h-1.5 rounded-pill shadow-[inset_0_0_0_1px_var(--g-line)]" />
                    )}
                  </span>
                  <span aria-hidden className="flex max-w-full flex-col items-center text-center">
                    <span className={cn('max-w-full truncate text-cap', isLeak ? 'text-g-accent-ink' : 'text-g-ink')}>{s.label}</span>
                    {s.sub ? <span className="max-w-full truncate text-faint text-g-muted">{s.sub}</span> : null}
                  </span>
                  <span className="sr-only">{name}</span>
                </>
              );
              return (
                <li key={s.id} className="relative flex min-w-0 flex-1 flex-col items-stretch">
                  {onSelect ? (
                    <button
                      type="button"
                      aria-pressed={selected === s.id}
                      onClick={() => onSelect(s, i)}
                      className={cn('flex flex-col items-center gap-2 rounded-[10px] px-1 py-1.5 outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus', selected === s.id && 'bg-[var(--gl-row-hover-bg)]')}
                    >
                      {body}
                    </button>
                  ) : (
                    <div className="flex flex-col items-center gap-2 px-1 py-1.5">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </ChartContainer>
    );
  }

  return (
    <ChartContainer label={label} className={className}>
      {effective !== 'ready' ? (
        <ChartState state={effective} height={height + 56} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
      ) : (
        <ul ref={ref} aria-label={label} className="m-0 flex list-none gap-0 p-0">
          {stages.map((s, i) => {
            const h = s.noBar || s.count == null || max === 0 ? 0 : Math.max(s.count > 0 ? 4 : 0, (s.count / max) * height);
            const name = `${s.label}: ${text(s)}${hasChip(i) ? `, ${stages[i].conversionNote ?? (conv[i] == null ? 'no conversion figure' : `${formatConversion(conv[i] as number)} from ${stages[i - 1].label}`)}` : ''}`;
            const body = (
              <>
                {s.count == null ? <span className="text-body text-g-muted">{ABSENT}</span> : <Figure text={text(s)} start={inView} />}
                <span aria-hidden className="relative flex w-full items-end justify-center" style={{ height }}>
                  <span className={cn('absolute inset-x-[18%] bottom-0 top-0 rounded-t-[8px] rounded-b-[3px]', s.noBar ? 'shadow-[inset_0_0_0_1px_var(--g-line)]' : 'glass-track')} />
                  {h > 0 ? (
                    <span
                      className={cn('relative block w-[64%] rounded-t-[8px] rounded-b-[3px]', inView ? 'glass-grow-y' : 'scale-y-0')}
                      style={{ height: h, background: color, ['--i' as string]: i }}
                    />
                  ) : null}
                </span>
                <span aria-hidden className="flex max-w-full flex-col items-center text-center">
                  <span className="max-w-full truncate text-cap text-g-ink">{s.label}</span>
                  {s.sub ? <span className="max-w-full truncate text-faint text-g-muted">{s.sub}</span> : null}
                </span>
                <span className="sr-only">{name}</span>
              </>
            );
            return (
              <li key={s.id} className="relative flex min-w-0 flex-1 flex-col items-stretch">
                {hasChip(i) ? (
                  <span
                    aria-hidden
                    data-worst={i === worst || undefined}
                    className={cn(
                      'absolute start-0 z-[1] inline-flex -translate-x-1/2 items-center gap-0.5 whitespace-nowrap rounded-pill bg-g-card-2 px-1.5 py-0.5 text-[10.5px] tabular-nums glass-convex rtl:translate-x-1/2',
                      i === worst ? 'text-g-warn' : 'text-g-muted',
                    )}
                    style={{ top: 26 + height / 2 - 10 }}
                  >
                    {convText(i)}
                    <ChevronRight className="size-3" />
                  </span>
                ) : null}
                {onSelect ? (
                  <button
                    type="button"
                    aria-pressed={selected === s.id}
                    onClick={() => onSelect(s, i)}
                    className={cn('flex flex-col items-center gap-1.5 rounded-[10px] px-1 py-1.5 outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus', selected === s.id && 'bg-[var(--gl-row-hover-bg)]')}
                  >
                    {body}
                  </button>
                ) : (
                  <div className="flex flex-col items-center gap-1.5 px-1 py-1.5">{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </ChartContainer>
  );
}
