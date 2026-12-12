'use client';
import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { cn } from '@/lib/utils';
import { ChartDataTable, ChartState, type ChartStateKind } from '@/components/ui/chart';

/** A level 0 to 4 for a recorded day, or null when the day wasn't recorded (drawn hollow). */
export type ActivityLevel = 0 | 1 | 2 | 3 | 4 | null;
export type ActivityDay = {
  /** YYYY-MM-DD, a calendar day. */
  date: string;
  level: ActivityLevel;
  /** The raw amount, for the tooltip and the table (formatted with `format`). */
  value?: number;
};

export type ActivityGridProps = {
  /** Any order. A day in the window that isn't here counts as not recorded (null). */
  days: ActivityDay[];
  /** Accessible name, e.g. "Token burn, last year". */
  label: string;
  /** The last day drawn (today): YYYY-MM-DD or a Date. Days after it in its week draw nothing. */
  end?: string | Date;
  /** Columns (weeks), newest last. */
  weeks?: number;
  /** Cell size in px, fixed: never shrunk by the container. */
  cell?: number;
  /** The fill token levels 1 to 4 mix from, into the well. */
  color?: string;
  locale?: string;
  /** The amount on its own, e.g. (v) => `${short(v)} tokens`. */
  format?: (value: number) => string;
  /** The whole tooltip line for a day. Default "Tue 18 Nov 2026 · 4.2M tokens", or "· Not recorded". */
  dayTitle?: (day: ActivityDay, dateText: string) => string;
  /** Enter on a day, or a click. */
  onDay?: (day: ActivityDay) => void;
  legend?: boolean;
  /** Under the legend: a footnote or a panel of top items. */
  footer?: React.ReactNode;
  state?: ChartStateKind;
  onRetry?: () => void;
  setupHref?: string;
  emptyText?: string;
  className?: string;
};

const GAP = 3;
const DAY_MS = 86_400_000;
const ROW_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MIX = [0, 28, 50, 75, 100];

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const parse = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
function todayIso() {
  const n = new Date();
  return iso(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()));
}

export type ActivityCell = { date: string; day: ActivityDay | undefined; future: boolean };

/**
 * The window: `weeks` columns of 7 Monday-first days ending with the week that holds `end`. A cell after `end`
 * is future (drawn as nothing); a day missing from `days` is not recorded (level null).
 */
export function activityColumns(days: ActivityDay[], end: string, weeks: number): ActivityCell[][] {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const e = parse(end);
  const dow = (new Date(e).getUTCDay() + 6) % 7; // Monday 0
  const start = e - dow * DAY_MS - (weeks - 1) * 7 * DAY_MS;
  return Array.from({ length: weeks }, (_, c) =>
    Array.from({ length: 7 }, (_, r) => {
      const t = start + (c * 7 + r) * DAY_MS;
      const date = iso(t);
      const future = t > e;
      return { date, future, day: future ? undefined : (byDate.get(date) ?? { date, level: null }) };
    }),
  );
}

/** Month labels: the column where a new month's first Monday falls, skipped when within 3 columns of the last. */
export function monthLabels(cols: ActivityCell[][], locale?: string): { col: number; text: string }[] {
  const out: { col: number; text: string }[] = [];
  let prev = -1;
  cols.forEach((col, c) => {
    const m = Number(col[0].date.slice(5, 7));
    if (m !== prev) {
      if (c > 0 || Number(col[0].date.slice(8, 10)) <= 7) {
        const text = new Date(parse(col[0].date)).toLocaleDateString(locale, { month: 'short', timeZone: 'UTC' });
        if (!out.length || c - out[out.length - 1].col >= 3) out.push({ col: c, text });
      }
      prev = m;
    }
  });
  return out;
}

/**
 * ActivityGrid (L-W04-1): a year of days, one column per week, Monday first, at a fixed cell size. Levels 1 to 4
 * mix one colour token into the well; a day that wasn't recorded is a hollow outline; days after today draw nothing.
 * Month labels on top, Mon / Wed / Fri at the side, a Less to More legend under it. Narrow cards scroll it sideways
 * with the newest week in view. One tab stop: an ARIA grid with arrows, Home and End, a tooltip on hover and
 * focus, and a screen-reader table of the recorded days.
 */
export function ActivityGrid({
  days,
  label,
  end,
  weeks = 53,
  cell = 10,
  color = 'var(--g-accent)',
  locale,
  format = (v) => v.toLocaleString(locale),
  dayTitle,
  onDay,
  legend = true,
  footer,
  state = 'ready',
  onRetry,
  setupHref,
  emptyText,
  className,
}: ActivityGridProps) {
  const endIso = end ? (typeof end === 'string' ? end : iso(Date.UTC(end.getFullYear(), end.getMonth(), end.getDate()))) : todayIso();
  const cols = React.useMemo(() => activityColumns(days, endIso, weeks), [days, endIso, weeks]);
  const months = React.useMemo(() => monthLabels(cols, locale), [cols, locale]);
  const id = React.useId();
  const scroller = React.useRef<HTMLDivElement>(null);
  const [active, setActive] = React.useState<{ c: number; r: number } | null>(null);
  const [focused, setFocused] = React.useState(false);
  const [hover, setHover] = React.useState<{ c: number; r: number } | null>(null);
  const LABEL_W = Math.max(24, cell * 2.6);
  const gridH = 7 * cell + 6 * GAP;
  const height = gridH + 18 + (legend ? 26 : 0);

  React.useLayoutEffect(() => {
    const s = scroller.current;
    if (s) s.scrollLeft = s.scrollWidth; // newest week in view
  }, [state, weeks, cell]);

  const dateText = (date: string) => new Date(parse(date)).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const titleOf = (d: ActivityDay) => (dayTitle ? dayTitle(d, dateText(d.date)) : `${dateText(d.date)} · ${d.level === null ? 'Not recorded' : d.value != null ? format(d.value) : d.level === 0 ? 'None' : `Level ${d.level}`}`);
  const cellId = (c: number, r: number) => `${id}-c${c}-r${r}`;
  const lastReal = () => {
    for (let c = cols.length - 1; c >= 0; c--) for (let r = 6; r >= 0; r--) if (!cols[c][r].future) return { c, r };
    return { c: 0, r: 0 };
  };
  const at = active ?? lastReal();

  const move = (c: number, r: number) => {
    c = Math.max(0, Math.min(cols.length - 1, c));
    r = Math.max(0, Math.min(6, r));
    if (cols[c][r].future) return;
    setActive({ c, r });
    const el = document.getElementById(cellId(c, r));
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };
  const onKey = (e: React.KeyboardEvent) => {
    const { c, r } = at;
    const k = e.key;
    if (k === 'ArrowRight') move(c + 1, r);
    else if (k === 'ArrowLeft') move(c - 1, r);
    else if (k === 'ArrowDown') move(c, r + 1);
    else if (k === 'ArrowUp') move(c, r - 1);
    else if (k === 'Home') move(0, e.ctrlKey ? 0 : r);
    else if (k === 'End') {
      if (e.ctrlKey) {
        const l = lastReal();
        move(l.c, l.r);
      } else {
        let lc = cols.length - 1;
        while (lc > 0 && cols[lc][r].future) lc--;
        move(lc, r);
      }
    } else if (k === 'Enter' && onDay) {
      const d = cols[c][r].day;
      if (d) onDay(d);
    } else return;
    e.preventDefault();
  };

  if (state !== 'ready') {
    return (
      <div data-slot="activity-grid" data-state={state} className={cn('flex flex-col gap-2', className)}>
        <ChartState state={state} height={height} onRetry={onRetry} setupHref={setupHref} emptyText={emptyText} />
        {footer}
      </div>
    );
  }

  const tip = hover ?? (focused ? at : null);
  const tipDay = tip ? cols[tip.c][tip.r].day : undefined;
  const fill = (lv: ActivityLevel) => (lv === null ? undefined : `color-mix(in srgb, ${color} ${MIX[lv]}%, var(--g-well))`);
  const recorded = cols.flat().filter((x) => x.day && x.day.level !== null);

  return (
    <div data-slot="activity-grid" data-state="ready" className={cn('flex min-w-0 flex-col gap-2', className)}>
      <div ref={scroller} data-slot="activity-grid-scroll" className="relative min-w-0 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:thin]">
        <div className="relative w-max" style={{ paddingInlineStart: LABEL_W }}>
          {/* month labels */}
          <div aria-hidden className="relative h-[18px] text-faint text-g-muted">
            {months.map((m) => (
              <span key={m.col} className="absolute top-0 whitespace-nowrap" style={{ insetInlineStart: m.col * (cell + GAP) }}>
                {m.text}
              </span>
            ))}
          </div>
          {/* day labels: Mon, Wed, Fri */}
          <div aria-hidden className="absolute start-0 text-faint text-g-muted" style={{ top: 18, width: LABEL_W - 6 }}>
            {[0, 2, 4].map((r) => (
              <span key={r} className="absolute start-0 leading-none" style={{ top: r * (cell + GAP) + cell / 2 - 5 }}>
                {new Date(Date.UTC(2024, 0, 1 + r)).toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' })}
              </span>
            ))}
          </div>
          <div
            role="grid"
            aria-label={label}
            aria-activedescendant={focused ? cellId(at.c, at.r) : undefined}
            tabIndex={0}
            onKeyDown={onKey}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onMouseLeave={() => setHover(null)}
            className="relative grid rounded-[4px] outline-none focus-visible:glass-focus"
            style={{ gridTemplateRows: `repeat(7, ${cell}px)`, gridAutoFlow: 'column', gridAutoColumns: `${cell}px`, gap: GAP }}
          >
            {/* rows hold the accessible structure; cells are laid out column-first by display: contents */}
            {ROW_NAMES.map((name, r) => (
              <div key={name} role="row" aria-label={name} className="contents">
                {cols.map((col, c) => {
                  const x = col[r];
                  const d = x.day;
                  const isActive = focused && at.c === c && at.r === r;
                  return (
                    <div
                      key={x.date}
                      id={cellId(c, r)}
                      role="gridcell"
                      aria-label={d ? titleOf(d) : undefined}
                      aria-hidden={x.future || undefined}
                      aria-selected={isActive || undefined}
                      data-level={d ? (d.level ?? 'none') : undefined}
                      data-future={x.future ? '' : undefined}
                      onMouseEnter={() => !x.future && setHover({ c, r })}
                      onClick={() => {
                        if (x.future) return;
                        setActive({ c, r });
                        if (d && onDay) onDay(d);
                      }}
                      className={cn(
                        'rounded-[2px]',
                        x.future ? 'invisible' : d?.level === null ? 'shadow-[inset_0_0_0_1px_var(--g-line)]' : '',
                        isActive && 'outline outline-2 outline-offset-1 outline-[var(--g-focus)]',
                        onDay && !x.future && 'cursor-pointer',
                      )}
                      style={{ gridRow: r + 1, gridColumn: c + 1, background: d ? fill(d.level) : undefined }}
                    />
                  );
                })}
              </div>
            ))}
          </div>
          {tip && tipDay ? (
            <div
              role="tooltip"
              data-slot="activity-grid-tip"
              className="glass-layer pointer-events-none absolute z-10 -translate-x-1/2 whitespace-nowrap rounded-input px-2 py-1 text-faint text-g-ink"
              style={{ insetInlineStart: LABEL_W + tip.c * (cell + GAP) + cell / 2, top: 18 + tip.r * (cell + GAP) - 30 }}
            >
              {titleOf(tipDay)}
            </div>
          ) : null}
        </div>
      </div>
      {legend ? (
        <div data-slot="activity-grid-legend" className="flex items-center justify-end gap-1.5 text-faint text-g-muted">
          <span>Less</span>
          {[0, 1, 2, 3, 4].map((lv) => (
            <span key={lv} aria-hidden className="rounded-[2px]" style={{ width: Math.min(cell, 12), height: Math.min(cell, 12), background: fill(lv as ActivityLevel) }} />
          ))}
          <span>More</span>
          <span aria-hidden className="ms-2 rounded-[2px] shadow-[inset_0_0_0_1px_var(--g-line)]" style={{ width: Math.min(cell, 12), height: Math.min(cell, 12) }} />
          <span>Not recorded</span>
        </div>
      ) : null}
      {footer}
      <ChartDataTable caption={label} columns={['Day', 'Amount']} rows={recorded.map((x) => [dateText(x.date), x.day!.value != null ? format(x.day!.value) : `Level ${x.day!.level}`])} />
    </div>
  );
}
