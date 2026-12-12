import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ErrorLine } from '@/components/ui/error-line';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle, KeyValue } from '@/components/ui/item';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { TimelineStrip } from '@/components/ui/timeline-strip';
import { SectionHeader, Small } from '@/components/ui/typography';
import { journeyQuery, leadEventsQuery, type Journey, type JourneyEvent } from './api';
import { STAGE_LABEL, daysQuiet, likelihoodText, money } from './model';

const DAY = 86_400_000;

/** Touches on a time axis (days from the first touch), one segment per stage. */
function TouchStrip({ j }: { j: Journey }) {
  const t0 = Date.parse(`${j.touches[0]?.at ?? j.created_at}T00:00:00Z`);
  const last = Date.parse(`${j.last_touch_at}T00:00:00Z`);
  const span = Math.max(1, Math.round((last - t0) / DAY) + 1);
  const at = (d: string) => Math.max(0, Math.round((Date.parse(`${d}T00:00:00Z`) - t0) / DAY));
  return (
    <TimelineStrip
      label="Touches by stage"
      duration={span}
      formatValue={(v) => `day ${Math.round(v)}`}
      markers={j.touches.map((t) => ({ id: `${t.seq}`, at: at(t.at), tone: t.stage === 'converted' ? 'ok' : t.source === 'trakyo' ? 'accent' : 'muted', label: `${STAGE_LABEL[t.stage as keyof typeof STAGE_LABEL]}: ${t.label} (${t.at})` }))}
    />
  );
}

/** Trakyo events newest first: clicks, visits, forms (answers folded), bookings, payments with amounts. */
export function EventList({ events }: { events: JourneyEvent[] }) {
  if (events.length === 0) return <Small>No Trakyo events for this lead.</Small>;
  return (
    <ItemGroup divided data-testid="funnel-events">
      {events.map((e) => (
        <Item key={e.id} size="sm" data-testid="funnel-event" data-type={e.type} data-at={e.at}>
          <ItemContent>
            <ItemTitle>
              {e.type === 'payment' && e.amount ? `Payment ${money(e.amount.amount, e.amount.currency)}` : e.form_name ? `Form: ${e.form_name}` : `${e.type[0]?.toUpperCase() ?? ''}${e.type.slice(1)}`}
            </ItemTitle>
            <ItemDescription>
              {[e.title, e.source, new Date(e.at).toUTCString().slice(5, 22)].filter(Boolean).join(', ')}
            </ItemDescription>
            {e.answers.length > 0 ? (
              <Collapsible>
                <CollapsibleTrigger render={<Button size="sm" variant="ghost" />}>
                  <ChevronDown /> Answers
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <KeyValue items={e.answers.map(([k, v]) => ({ key: k, label: k.replace(/_/g, ' '), value: v }))} />
                </CollapsibleContent>
              </Collapsible>
            ) : null}
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  );
}

/** The journey sheet (`?lead=<source>:<id>`, 560 px, §3.6). */
export function JourneySheet({ id, sample, onClose }: { id: string | undefined; sample: boolean; onClose: () => void }) {
  const q = useQuery({ ...journeyQuery(id ?? '', sample), enabled: !!id });
  const j = q.data;
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()}>
      <SheetContent size={560} data-testid="funnel-journey-sheet">
        <SheetHeader>
          <SheetTitle>{j?.name ?? 'Journey'}</SheetTitle>
          <SheetDescription>
            {j ? `${STAGE_LABEL[j.stage as keyof typeof STAGE_LABEL]}, ${j.state}, ${daysQuiet(j.days_quiet)}` : q.isPending ? 'Loading' : ''}
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-5">
          {q.isPending && id ? <Skeleton lines={6} /> : null}
          {q.error ? <ErrorLine>{q.error instanceof Error ? q.error.message : 'The journey could not be read.'}</ErrorLine> : null}
          {j ? (
            <>
              <TouchStrip j={j} />
              <KeyValue
                items={[
                  { label: 'Person', value: j.person ?? 'Not recorded' },
                  { label: 'Company', value: j.company ?? 'Not recorded' },
                  { label: 'Role', value: j.role ?? 'Not recorded' },
                  { label: 'Email', value: j.email ?? 'Not recorded' },
                  { label: 'Phone', value: j.phone ?? 'Not recorded' },
                  { label: 'Likelihood', value: likelihoodText(j.likelihood) },
                  { label: 'Value', value: j.value ? money(j.value.amount, j.value.currency) : 'Not reported' },
                  { label: 'Source', value: j.source === 'gohighlevel' ? 'GoHighLevel' : 'Attio' },
                ]}
              />
              <section className="flex flex-col gap-2">
                <SectionHeader as="h3" size={22} title="Touches" />
                <ItemGroup divided>
                  {j.touches.map((t) => (
                    <Item key={t.seq} size="sm">
                      <ItemContent>
                        <ItemTitle>{t.label}</ItemTitle>
                        <ItemDescription>
                          {STAGE_LABEL[t.stage as keyof typeof STAGE_LABEL]}, {t.at}
                        </ItemDescription>
                      </ItemContent>
                      {t.source === 'trakyo' ? <Badge variant="outline">Trakyo</Badge> : null}
                    </Item>
                  ))}
                </ItemGroup>
              </section>
              {j.trakyo_lead_id ? (
                <section className="flex flex-col gap-2">
                  <SectionHeader as="h3" size={22} title="Trakyo events" caption="Newest first." />
                  <EventList events={j.events ?? []} />
                </section>
              ) : null}
            </>
          ) : null}
        </SheetBody>
        {j?.crm_url ? (
          <SheetFooter>
            <Button variant="outline" render={<a href={j.crm_url} target="_blank" rel="noreferrer" />}>
              <ExternalLink /> Open in {j.source === 'gohighlevel' ? 'GoHighLevel' : 'Attio'}
            </Button>
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

/** A Trakyo lead's events (`?lead=trakyo:<id>` on Attribution). */
export function LeadSheet({ id, sample, onClose }: { id: string | undefined; sample: boolean; onClose: () => void }) {
  const q = useQuery({ ...leadEventsQuery(id ?? '', sample), enabled: !!id });
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()}>
      <SheetContent size={560} data-testid="funnel-lead-sheet">
        <SheetHeader>
          <SheetTitle>Lead journey</SheetTitle>
          <SheetDescription>Every Trakyo event for this lead, newest first.</SheetDescription>
        </SheetHeader>
        <SheetBody>
          {q.isPending && id ? <Skeleton lines={6} /> : null}
          {q.error ? <ErrorLine>{q.error instanceof Error ? q.error.message : 'The events could not be read.'}</ErrorLine> : null}
          {q.data ? <EventList events={q.data.events} /> : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
