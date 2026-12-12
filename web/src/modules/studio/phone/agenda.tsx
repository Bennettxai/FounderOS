import * as React from 'react';
import { useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useOnline } from '@/pwa/runtime';
import { calendarQuery, type CalendarView, type Entry } from '../api';

/**
 * The calendar on a phone (W14-14; W14 §4.3): an agenda. Days are sections
 * starting today, items are cards with their type and status, and two weeks
 * are loaded. "Add an idea for this day" opens Capture with the day set. No
 * month grid and no drag on the phone; the desktop calendar is unchanged (D3).
 */

export const AGENDA_DAYS = 14;

function iso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** The two weeks from today, and the months they touch. */
export function agendaDays(today = new Date()): { days: string[]; months: string[] } {
  const days: string[] = [];
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  for (let i = 0; i < AGENDA_DAYS; i++) days.push(iso(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
  const months = [...new Set(days.map((d) => d.slice(0, 7)))];
  return { days, months };
}

function dayLabel(day: string, today: string): string {
  if (day === today) return 'Today';
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (day === iso(tomorrow)) return 'Tomorrow';
  return date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
}

function typeOf(e: Entry): string {
  return e.edit_id ? 'Video' : e.idea_id ? 'Idea' : 'Plan';
}

function statusOf(e: Entry): { label: string; tone: 'neutral' | 'accent' | 'ok' } {
  if (e.draft) return { label: 'Draft', tone: 'neutral' };
  if (e.platforms?.length) return { label: `Planned for ${e.platforms.join(', ')}`, tone: 'accent' };
  return { label: 'Planned', tone: 'ok' };
}

export function PhoneAgenda() {
  const online = useOnline();
  const { days, months } = React.useMemo(() => agendaDays(), []);
  const qs = useQueries({ queries: months.map((m) => calendarQuery(m)) });
  const pending = qs.some((q) => q.isPending);
  const error = qs.find((q) => q.error && !q.data)?.error ?? null;
  const byDay = new Map<string, Entry[]>();
  for (const q of qs) for (const d of (q.data as CalendarView | undefined)?.days ?? []) byDay.set(d.day, [...d.entries].sort((a, b) => a.position - b.position));
  const updated = Math.min(...qs.map((q) => q.dataUpdatedAt).filter((t) => t > 0));
  const today = days[0]!;

  return (
    <div className="flex flex-col gap-4" data-testid="phone-agenda">
      {!online && !pending && Number.isFinite(updated) ? (
        <p className="m-0 text-cap text-g-muted">Last updated {new Date(updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}</p>
      ) : null}
      {error ? <p className="m-0 text-body text-g-err">{error.message}</p> : null}
      {days.map((day) => {
        const items = byDay.get(day) ?? [];
        return (
          <section key={day} aria-label={dayLabel(day, today)} data-testid="agenda-day" data-day={day} className="flex flex-col gap-2">
            <h2 className="m-0 flex items-center justify-between gap-2 text-cap font-medium text-g-muted">
              <span>{dayLabel(day, today)}</span>
              <Button variant="ghost" size="sm" className="min-h-11" render={<Link to="/capture" search={{ day }} />} data-testid="agenda-add-idea" aria-label={`Add an idea for ${dayLabel(day, today)}`}>
                <Plus className="size-4" /> Add an idea for this day
              </Button>
            </h2>
            {pending ? (
              <Skeleton className="h-14 w-full" />
            ) : items.length ? (
              items.map((e) => <AgendaCard key={e.id} e={e} />)
            ) : (
              <p className="m-0 text-cap text-g-dim">Nothing planned.</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function AgendaCard({ e }: { e: Entry }) {
  const st = statusOf(e);
  const body = (
    <CardContent className="flex items-center gap-3 py-3">
      {e.poster_url ? <img src={e.poster_url} alt="" className="h-12 w-[72px] flex-none rounded-[8px] object-cover" /> : null}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-body text-g-ink">{e.title}</span>
        <span className="flex flex-wrap items-center gap-2 text-cap text-g-muted">
          <Badge size="xs" variant="outline" data-testid="agenda-type">
            {typeOf(e)}
          </Badge>
          <Badge size="xs" tone={st.tone} data-testid="agenda-status">
            {st.label}
          </Badge>
          {e.time ? <span>{e.time.slice(0, 5)}</span> : null}
        </span>
      </span>
    </CardContent>
  );
  return (
    <Card data-testid="agenda-item" data-entry={e.id}>
      {e.edit_id ? (
        <Link to="/studio/videos/$id" params={{ id: e.edit_id }} className="block min-h-11 rounded-card outline-none focus-visible:glass-focus">
          {body}
        </Link>
      ) : (
        body
      )}
    </Card>
  );
}
