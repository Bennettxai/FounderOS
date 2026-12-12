'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { AlertCircle, ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Spinner } from '@/components/ui/spinner';
import { Swatch } from '@/components/ui/swatch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * Content calendar block (SPEC §15.2, FounderOS M02 §3.14): a month of posting
 * slots. Weekday headers carry the pillar swatch; entries show a poster, the
 * title and platform dots. Outside and past days lower their light and dim
 * their contents; the face stays whole (GladOS hub-day rules).
 *
 * Moving (D23): with `onMove`, cards drag between days and to and from the
 * "Not placed" tray (`unplaced`). The move shows at once and rolls back with the
 * reason when `onMove` rejects. Without a pointer: click a tray card, or press M
 * on a calendar card, to pick it; empty slots then read "Place here" and Escape
 * cancels (WCAG 2.5.7). Past days, other months and posted cards don't move.
 */
export type CalendarPillar = { name: string; color: string };
export type CalendarItem = {
  id: string;
  title: string;
  poster?: string;
  platforms?: { id: string; label: string; color: string }[];
  status?: 'draft' | 'scheduled' | 'posted' | 'failed';
};
export type CalendarEntry = CalendarItem & {
  /** yyyy-mm-dd */
  date: string;
  slot: number;
};
/** Where a card goes: a day's slot, or null for the "Not placed" tray. */
export type CalendarMoveTarget = { date: string; slot: number } | null;

export type ContentCalendarProps = {
  /** Any date inside the month to show. */
  month: Date;
  onMonthChange?: (month: Date) => void;
  entries: CalendarEntry[];
  /** Index 0 = Monday. */
  pillars?: (CalendarPillar | null)[];
  slotsPerDay?: number;
  onEntryClick?: (entry: CalendarEntry) => void;
  onSlotClick?: (date: string, slot: number) => void;
  /** Toolbar actions on the right (Autofill, Confirm drafts…). */
  actions?: React.ReactNode;
  today?: Date;
  locale?: string;
  className?: string;
  /** Cards with no day yet. Passing it shows the "Not placed" tray. */
  unplaced?: CalendarItem[];
  unplacedTitle?: string;
  /** A tray card was clicked (without `onMove`; with it, a click picks the card). */
  onUnplacedClick?: (item: CalendarItem) => void;
  /**
   * Makes cards movable. Reject (with an Error or a string such as `full`, `already_placed` or
   * `platform not connected: youtube`) to roll the move back; the reason is shown. A move stays
   * on screen until `entries` or `unplaced` change, so update them when the server agrees.
   */
  onMove?: (item: CalendarItem, to: CalendarMoveTarget) => Promise<unknown> | void;
  /** The alert line for a refused move. */
  moveErrorText?: (reason: string, item: CalendarItem, to: CalendarMoveTarget) => string;
};

type Placed = CalendarItem & { date?: string; slot?: number };
type Move = { to: CalendarMoveTarget; item: CalendarItem; settled: boolean };
const MIME = 'application/x-glass-calendar-item';

/** GladOS's refusal reasons in words. Anything else is shown as it came. */
export function moveReasonText(reason: string): string {
  if (reason === 'full') return 'That day is full.';
  if (reason === 'already_placed') return "It's already placed.";
  const p = /^platform not connected:\s*(.+)$/i.exec(reason);
  if (p) return `${p[1]} isn't connected.`;
  return reason;
}
const reasonOf = (err: unknown): string =>
  err instanceof Error ? err.message : typeof err === 'string' ? err : String((err as { reason?: unknown })?.reason ?? 'unknown');

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const STATUS = { draft: 'shadow-[inset_0_0_0_1px_var(--g-line)] [&_img]:opacity-60', scheduled: '', posted: '', failed: 'shadow-[inset_0_0_0_1px_var(--g-err)]' } as const;
const STATUS_LABEL = { draft: 'Draft', scheduled: 'Scheduled', posted: 'Posted', failed: 'Failed' } as const;

export function ContentCalendar({
  month,
  onMonthChange,
  entries,
  pillars = [],
  slotsPerDay = 2,
  onEntryClick,
  onSlotClick,
  actions,
  today: todayProp,
  locale: localeProp,
  className,
  unplaced,
  unplacedTitle = 'Not placed',
  onUnplacedClick,
  onMove,
  moveErrorText,
}: ContentCalendarProps) {
  // "Today" and the browser's locale aren't known on the server. Until mount, render with no today and a fixed
  // locale so hydration matches; then the real ones apply. Pass `today` and `locale` to render them on the server.
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const today = todayProp ?? (mounted ? new Date() : null);
  const locale = localeProp ?? (mounted ? undefined : 'en-US');
  const rootRef = React.useRef<HTMLElement>(null);
  const trayId = React.useId();

  // optimistic moves, by card id; a settled one stays until the data changes
  const [moves, setMoves] = React.useState<Map<string, Move>>(() => new Map());
  React.useEffect(() => setMoves((m) => (m.size ? new Map([...m].filter(([, v]) => !v.settled)) : m)), [entries, unplaced]);
  const [refused, setRefused] = React.useState<string | null>(null);
  const [said, setSaid] = React.useState('');
  const [picked, setPicked] = React.useState<CalendarItem | null>(null);
  const [dragId, setDragId] = React.useState<string | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  const focusNext = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!focusNext.current) return;
    const el = rootRef.current?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(focusNext.current)}"]`);
    focusNext.current = null;
    el?.focus();
  });

  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7; // Monday first
  const start = new Date(first);
  start.setDate(first.getDate() - offset);
  const days = Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return d;
  });
  const weeks = days.slice(35).every((d) => d.getMonth() !== month.getMonth()) ? 5 : 6;
  const todayIso = today ? iso(today) : '';
  const monthKey = iso(first).slice(0, 7);

  const { byDay, tray, byId } = React.useMemo(() => {
    const all = new Map<string, Placed>();
    for (const e of entries) all.set(e.id, e);
    for (const u of unplaced ?? []) if (!all.has(u.id)) all.set(u.id, { ...u, date: undefined, slot: undefined });
    for (const [id, mv] of moves) {
      const base = all.get(id) ?? mv.item;
      all.set(id, mv.to ? { ...base, date: mv.to.date, slot: mv.to.slot } : { ...base, date: undefined, slot: undefined });
    }
    const m = new Map<string, CalendarEntry[]>();
    const t: CalendarItem[] = [];
    for (const e of all.values()) {
      if (e.date === undefined || e.slot === undefined) t.push(e);
      else m.set(e.date, [...(m.get(e.date) ?? []), e as CalendarEntry]);
    }
    return { byDay: m, tray: t, byId: all };
  }, [entries, unplaced, moves]);

  const canDrop = (date: string) => Boolean(onMove) && date >= todayIso && date.slice(0, 7) === monthKey;
  const movable = (e: CalendarItem) => Boolean(onMove) && e.status !== 'posted';
  const dayName = (date: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'full' }).format(new Date(`${date}T12:00:00`));
  const freeSlot = (date: string, except: string) => {
    const taken = new Set((byDay.get(date) ?? []).filter((x) => x.id !== except).map((x) => x.slot));
    for (let s = 0; s < slotsPerDay; s++) if (!taken.has(s)) return s;
    return Math.max(slotsPerDay, ...taken) + 1; // past the end: the server says whether the day is full
  };

  const move = (item: CalendarItem, to: CalendarMoveTarget, focus = false) => {
    if (!onMove) return;
    const now = byId.get(item.id);
    if (to ? now?.date === to.date && now?.slot === to.slot : now?.date === undefined) return;
    if (to && !canDrop(to.date)) return;
    setMoves((m) => new Map(m).set(item.id, { to, item, settled: false }));
    setRefused(null);
    setPicked(null);
    if (focus) focusNext.current = item.id;
    const same = (mv: Move | undefined) => mv && (mv.to === to || (mv.to && to && mv.to.date === to.date && mv.to.slot === to.slot));
    Promise.resolve()
      .then(() => onMove(item, to))
      .then(
        () => {
          setMoves((m) => {
            const mv = m.get(item.id);
            return same(mv) ? new Map(m).set(item.id, { ...mv!, settled: true }) : m;
          });
          setSaid(to ? `Moved “${item.title}” to ${dayName(to.date)}, slot ${to.slot + 1}.` : `Moved “${item.title}” to ${unplacedTitle}.`);
        },
        (err: unknown) => {
          setMoves((m) => {
            if (!same(m.get(item.id))) return m;
            const n = new Map(m);
            n.delete(item.id);
            return n;
          });
          const reason = reasonOf(err);
          setRefused(moveErrorText ? moveErrorText(reason, item, to) : `Couldn’t move “${item.title}”. ${moveReasonText(reason)}`);
        },
      );
  };

  const pick = (item: CalendarItem | null) => {
    setPicked(item);
    setSaid(item ? `Picked “${item.title}”. Choose a slot, or press Escape.` : 'Move cancelled.');
  };

  const dragProps = (e: CalendarItem) =>
    movable(e)
      ? {
          draggable: true,
          onDragStart: (ev: React.DragEvent) => {
            ev.dataTransfer.setData(MIME, e.id);
            ev.dataTransfer.setData('text/plain', e.title);
            ev.dataTransfer.effectAllowed = 'move';
            setDragId(e.id);
          },
          onDragEnd: () => {
            setDragId(null);
            setOver(null);
          },
        }
      : {};
  const dropProps = (zone: string, to: (ev: React.DragEvent, item: CalendarItem) => CalendarMoveTarget) => ({
    onDragOver: (ev: React.DragEvent) => {
      if (!dragId && !ev.dataTransfer.types.includes(MIME)) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      if (over !== zone) setOver(zone);
    },
    onDragLeave: (ev: React.DragEvent) => {
      if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setOver((o) => (o === zone ? null : o));
    },
    onDrop: (ev: React.DragEvent) => {
      const id = ev.dataTransfer.getData(MIME) || dragId;
      const item = id ? byId.get(id) : undefined;
      setOver(null);
      setDragId(null);
      if (!item) return;
      ev.preventDefault();
      move(item, to(ev, item));
    },
  });

  const weekday = (i: number) => new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(2024, 0, 1 + i));
  const renderEntry = (e: CalendarItem, inTray = false) => {
    const mv = moves.get(e.id);
    const pending = mv && !mv.settled;
    const isPicked = picked?.id === e.id;
    const canMove = movable(e);
    return (
      <button
        key={e.id}
        type="button"
        data-entry-id={e.id}
        data-pending={pending ? '' : undefined}
        data-dragging={dragId === e.id ? '' : undefined}
        aria-busy={pending || undefined}
        aria-pressed={inTray && onMove ? isPicked : undefined}
        aria-keyshortcuts={canMove && !inTray ? 'M' : undefined}
        onClick={() => {
          if (inTray) return onMove ? pick(isPicked ? null : e) : onUnplacedClick?.(e);
          if (isPicked) return pick(null);
          onEntryClick?.(e as CalendarEntry);
        }}
        onKeyDown={(ev) => {
          if (canMove && !inTray && (ev.key === 'm' || ev.key === 'M') && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
            ev.preventDefault();
            pick(isPicked ? null : e);
          }
        }}
        title={e.status ? `${e.title} · ${STATUS_LABEL[e.status]}` : e.title}
        {...dragProps(e)}
        className={cn(
          'flex min-w-0 items-center gap-1.5 rounded-[9px] bg-g-card-2 p-1 text-start shadow-[var(--g-shadow-sm)] outline-none glass-transition hover:shadow-[var(--g-shadow-sm),0_0_0_1px_rgba(var(--g-accent-rgb),0.25)] focus-visible:glass-focus',
          STATUS[e.status ?? 'scheduled'],
          inTray && 'w-44',
          canMove && 'cursor-grab active:cursor-grabbing',
          (pending || isPicked) && 'shadow-[var(--g-shadow-sm),0_0_0_1.5px_rgba(var(--g-accent-rgb),0.7)] hover:shadow-[var(--g-shadow-sm),0_0_0_1.5px_rgba(var(--g-accent-rgb),0.7)]',
          'data-[dragging]:[&>*]:opacity-45',
        )}
      >
        {e.poster ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={e.poster} alt="" className="h-6 w-[14px] flex-none rounded-[4px] object-cover" />
        ) : null}
        <span className="min-w-0 flex-1 truncate text-faint text-g-ink">{e.title}</span>
        {pending ? <Spinner size="xs" aria-hidden className="flex-none" /> : null}
        {e.status === 'failed' ? <AlertCircle aria-hidden className="size-3 flex-none text-g-err" /> : null}
        {e.status || e.platforms?.length || isPicked ? (
          <span className="sr-only">
            {e.status ? `, ${STATUS_LABEL[e.status]}` : ''}
            {e.platforms?.length ? `, ${e.platforms.map((p) => p.label).join(', ')}` : ''}
            {isPicked ? ', picked' : ''}
          </span>
        ) : null}
        {e.platforms?.length ? (
          <span aria-hidden className="flex flex-none gap-0.5">
            {e.platforms.map((p) => (
              <span key={p.id} title={p.label} className="size-1.5 rounded-full" style={{ backgroundColor: p.color }} />
            ))}
          </span>
        ) : null}
      </button>
    );
  };
  const shift = (n: number) => onMonthChange?.(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const overRing = <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1.5px_rgba(var(--g-accent-rgb),0.6)]" />;
  const pickedPlaced = picked ? byId.get(picked.id)?.date !== undefined : false;
  return (
    <section
      ref={rootRef}
      data-slot="content-calendar"
      aria-label="Posting calendar"
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && picked) {
          ev.stopPropagation();
          const id = picked.id;
          pick(null);
          focusNext.current = id;
        }
      }}
      className={cn('flex flex-col gap-4', className)}
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="m-0 min-w-40 text-section font-light text-g-ink">{new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(month)}</h2>
        <ButtonGroup>
          <Button size="icon-sm" aria-label="Previous month" onClick={() => shift(-1)}>
            <ChevronLeft />
          </Button>
          <Button size="sm" onClick={() => onMonthChange?.(new Date((today ?? new Date()).getFullYear(), (today ?? new Date()).getMonth(), 1))}>
            Today
          </Button>
          <Button size="icon-sm" aria-label="Next month" onClick={() => shift(1)}>
            <ChevronRight />
          </Button>
        </ButtonGroup>
        <div className="ms-auto flex flex-wrap gap-2">{actions}</div>
      </div>
      {onMove ? (
        <span role="status" className="sr-only">
          {said}
        </span>
      ) : null}
      {refused ? (
        <div role="alert" data-slot="calendar-move-error" className="flex items-center gap-2 rounded-[12px] bg-g-err-soft px-3 py-2 text-cap text-g-ink glass-tone-err">
          <AlertCircle aria-hidden className="size-3.5 flex-none text-g-err" />
          <span className="min-w-0 flex-1">{refused}</span>
          <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={() => setRefused(null)}>
            <X />
          </Button>
        </div>
      ) : null}
      {/* a table, not a grid: cells hold ordinary buttons and there is no arrow-key model */}
      <div role="table" aria-label="Month" className="grid grid-cols-7 gap-1.5">
        <div role="row" className="contents">
          {Array.from({ length: 7 }, (_, i) => {
            const p = pillars[i];
            return (
              <div role="columnheader" key={i} className="flex items-center gap-1.5 px-1.5 pb-1 text-faint uppercase tracking-wider text-g-muted">
                {p ? (
                  <Tooltip>
                    <TooltipTrigger render={<span className="inline-flex rounded-full outline-none focus-visible:glass-focus" tabIndex={0} />}>
                      <Swatch color={p.color} label={`Pillar: ${p.name}`} size="sm" className="size-3" />
                    </TooltipTrigger>
                    <TooltipContent>{p.name}</TooltipContent>
                  </Tooltip>
                ) : null}
                {weekday(i)}
              </div>
            );
          })}
        </div>
        {Array.from({ length: weeks }, (_, w) => (
          <div role="row" key={w} className="contents">
            {days.slice(w * 7, w * 7 + 7).map((d) => {
              const key = iso(d);
              const outside = d.getMonth() !== month.getMonth();
              const past = key < todayIso;
              // other months' entries belong to their own month view
              const list = outside ? [] : (byDay.get(key) ?? []);
              const placed = new Set<string>();
              const droppable = canDrop(key);
              return (
                <div
                  role="cell"
                  key={key}
                  data-glass="page"
                  data-date={key}
                  {...(droppable
                    ? dropProps(`day:${key}`, (ev, item) => {
                        const slotEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-slot-index]');
                        return { date: key, slot: slotEl ? Number(slotEl.dataset.slotIndex) : freeSlot(key, item.id) };
                      })
                    : {})}
                  className={cn(
                    'glass-face glass-raised relative flex min-h-28 min-w-0 flex-col gap-1 rounded-[14px] p-1.5',
                    // lower the light, never fade the face; text stays readable (contrast)
                    past && '[--gl-rim-a:11%] [--gl-low-a:20%] [--gl-pool-a:6%]',
                    outside && '[--gl-rim-a:7%] [--gl-low-a:12%] [--gl-pool-a:3%]',
                  )}
                >
                  {over === `day:${key}` ? overRing : null}
                  <span className={cn('px-1 text-faint tabular-nums', key === todayIso ? 'font-medium text-g-accent-ink' : outside ? 'text-g-muted' : 'text-g-ink')}>
                    <span aria-hidden>{d.getDate()}</span>
                    <span className="sr-only">{new Intl.DateTimeFormat(locale, { dateStyle: 'full' }).format(d)}{key === todayIso ? ', today' : ''}</span>
                  </span>
                  {Array.from({ length: slotsPerDay }, (_, s) => {
                    const e = list.find((x) => x.slot === s);
                    if (e) placed.add(e.id);
                    if (!e) {
                      if (picked && droppable) {
                        return (
                          <button
                            key={s}
                            type="button"
                            data-slot-index={s}
                            aria-label={`Place “${picked.title}” in slot ${s + 1}, ${dayName(key)}`}
                            onClick={() => move(picked, { date: key, slot: s }, true)}
                            className="flex h-7 items-center justify-center rounded-[9px] text-faint text-g-accent-ink shadow-[inset_0_0_0_1px_rgba(var(--g-accent-rgb),0.45)] outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus"
                          >
                            Place here
                          </button>
                        );
                      }
                      return onSlotClick && !past && !outside ? (
                        <button
                          key={s}
                          type="button"
                          data-slot-index={s}
                          aria-label={`Add to slot ${s + 1}`}
                          onClick={() => onSlotClick(key, s)}
                          className="group/slot flex h-7 items-center justify-center rounded-[9px] text-g-muted outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus"
                        >
                          <Plus className="size-3.5 opacity-0 transition-opacity group-hover/slot:opacity-100 group-focus-visible/slot:opacity-100" />
                        </button>
                      ) : (
                        <span key={s} data-slot-index={s} className="h-7" />
                      );
                    }
                    return renderEntry(e);
                  })}
                  {/* two entries in one slot, or a slot past slotsPerDay: shown, never dropped */}
                  {list.filter((x) => !placed.has(x.id)).map((x) => renderEntry(x))}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {unplaced ? (
        <section
          aria-labelledby={trayId}
          data-slot="calendar-unplaced"
          {...(onMove ? dropProps('tray', () => null) : {})}
          className="glass-face glass-raised relative flex flex-col gap-2 rounded-[14px] p-2.5"
        >
          {over === 'tray' ? overRing : null}
          <h3 id={trayId} className="m-0 flex items-center gap-2 px-1 text-cap font-medium text-g-ink">
            {unplacedTitle}
            <span className="tabular-nums text-g-muted">{tray.length}</span>
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {tray.map((x) => renderEntry(x, true))}
            {picked && pickedPlaced ? (
              <button
                type="button"
                onClick={() => move(picked, null, true)}
                className="flex h-8 items-center justify-center rounded-[9px] px-3 text-faint text-g-accent-ink shadow-[inset_0_0_0_1px_rgba(var(--g-accent-rgb),0.45)] outline-none glass-transition hover:bg-[var(--gl-row-hover-bg)] focus-visible:glass-focus"
              >
                Unplace “{picked.title}”
              </button>
            ) : null}
            {!tray.length && !(picked && pickedPlaced) ? <p className="m-0 px-1 text-faint text-g-muted">Everything is placed.</p> : null}
          </div>
        </section>
      ) : null}
    </section>
  );
}
