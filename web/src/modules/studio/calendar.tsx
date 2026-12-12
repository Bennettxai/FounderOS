import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { MessageSquare } from 'lucide-react';
import { ContentCalendar, type CalendarEntry, type CalendarItem, type CalendarMoveTarget } from '@/components/content-calendar';
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Chip } from '@/components/ui/chip';
import { Combobox, ComboboxChips, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Item, ItemContent, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Input } from '@/components/ui/input';
import { NumberField } from '@/components/ui/number-field';
import { Progress } from '@/components/ui/progress';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { SwatchGroup } from '@/components/ui/swatch';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import {
  againIdea,
  captureIdea,
  existingIdea,
  ideaLinksQuery,
  mergeIdea,
  undoAction,
  type Idea,
  type LooksLike,
  StudioError,
  anglesQuery,
  calendarQuery,
  entriesBulk,
  findAngles,
  ideasQuery,
  patchEntry,
  patchIdea,
  pickAngle,
  placeEntry,
  removeEntry,
  savePillars,
  saveTargets,
  studioKeys,
  type Entry,
  type Pillar,
} from './api';
import { PLATFORMS, PLATFORM_COLOR, PLATFORM_LABEL, entryRefusal, monthDate, monthKey, tokenColor } from './model';
import { PostDialog } from './post';
import { NotSetUp, StudioErrorLine, atLeast, messageOf, useConfirmGate, useStudioRole, useStudioStatus } from './states';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TOKENS = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'];

/** A refused move's reason in the library's words (D23), from the server's 409 code. */
export function moveReason(e: unknown): string {
  const code = e instanceof StudioError ? e.code : undefined;
  if (code === 'slot_full') return 'full';
  if (code === 'already_placed') return 'already_placed';
  if (code?.startsWith('platform_not_connected')) return `platform not connected: ${code.split(':')[1]?.trim() ?? ''}`;
  return messageOf(e);
}

/** The library reason in Studio's wording (§3.14): "That day already has 2 posts" and the rest. */
export function moveReasonText(reason: string): string {
  if (reason === 'full') return entryRefusal('slot_full', reason);
  if (reason === 'already_placed') return entryRefusal('already_placed', reason);
  const p = /^platform not connected:\s*(.*)$/.exec(reason);
  if (p) return entryRefusal(`platform_not_connected: ${p[1]}`, reason);
  return reason;
}

/**
 * Calendar and ideas (§3.14): 2 slots a day and the library's "Not placed"
 * tray. A manager drags a card (or picks it with a click or M) onto a day, back
 * to the tray, or to another day; the move shows at once and rolls back with
 * the server's reason. The entry dialog, the toolbar and the idea sheet stay.
 */
export function CalendarScreen({ month, idea, onMonth, onIdea }: { month?: string; idea?: string; onMonth: (m: string) => void; onIdea: (id: string | undefined) => void }) {
  const qc = useQueryClient();
  const key = month ?? monthKey(new Date());
  const q = useQuery(calendarQuery(key));
  const status = useStudioStatus();
  const { role } = useStudioRole();
  const manager = atLeast(role, 'manager');
  const [filter, setFilter] = React.useState<'all' | 'idea' | 'edit'>('all');
  const [entry, setEntry] = React.useState<Entry | null>(null);
  const [newIdea, setNewIdea] = React.useState(false);
  const [looks, setLooks] = React.useState<LooksLike[]>([]);
  const [dialog, setDialog] = React.useState<'pillars' | 'targets' | null>(null);
  const zernio = status.ready('zernio');

  useScreenContext({
    title: 'Studio calendar',
    selectedIds: [entry ? `entry:${entry.id}` : null, idea ? `idea:${idea}` : null].filter((x): x is string => !!x),
    summary: q.data ? `${key}: ${q.data.days.reduce((n, d) => n + d.entries.length, 0)} placed, ${q.data.unplaced.length} unplaced.` : undefined,
  });

  const bulk = async (op: 'autofill' | 'confirm' | 'discard') => {
    try {
      await entriesBulk(op, key);
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };

  if (q.isPending) return <Skeleton lines={6} />;
  if (q.error) return <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />;
  const v = q.data;
  const entries = v.days.flatMap((d) => d.entries);
  const drafts = entries.filter((e) => e.draft).length;
  const calEntries: CalendarEntry[] = entries.map((e) => ({
    id: e.id,
    date: e.day,
    slot: e.position - 1,
    title: e.title,
    poster: e.poster_url ?? undefined,
    status: e.draft ? 'draft' : 'scheduled',
    platforms: e.platforms.map((p) => ({ id: p, label: zernio ? (PLATFORM_LABEL[p] ?? p) : 'Posted by hand', color: PLATFORM_COLOR[p] ?? 'var(--g-dim)' })),
  }));
  const pillarAt = (i: number) => {
    const p = v.pillars.find((x) => x.weekday === i);
    return p?.name ? { name: p.name, color: tokenColor(p.colour_token) } : null;
  };
  // Tray ids carry the kind, so an idea or video never shares an id with an entry.
  const unplaced = v.unplaced.filter((u) => filter === 'all' || u.kind === filter);
  const tray: CalendarItem[] = unplaced.map((u) => ({ id: `${u.kind}:${u.id}`, title: u.title }));
  const trayOf = (id: string) => v.unplaced.find((u) => `${u.kind}:${u.id}` === id);
  const monthName = new Intl.DateTimeFormat('en-US', { month: 'long' }).format(monthDate(key));

  /** One move (D23): tray to a day places it, a day to a day moves it, a day to the tray removes the entry. Rejects with the reason. */
  const move = async (item: CalendarItem, to: CalendarMoveTarget) => {
    const u = trayOf(item.id);
    try {
      if (u && to) await placeEntry({ [u.kind === 'edit' ? 'edit_id' : 'idea_id']: u.id, day: to.date, position: to.slot + 1, platforms: ['instagram'] });
      else if (!u && to) await patchEntry(item.id, { day: to.date, position: to.slot + 1 });
      else if (!u) await removeEntry(item.id);
    } catch (e) {
      const reason = moveReason(e);
      toast({ title: moveReasonText(reason), tone: 'err' });
      throw new Error(reason, { cause: e });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.calendar(key) });
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="calendar">
      {!zernio && !status.isPending ? <NotSetUp dep="zernio">Zernio is not set up. Platform dots read "Posted by hand" and there is no Post.</NotSetUp> : null}
      {drafts ? (
        <Alert data-testid="drafts-banner">
          <AlertDescription>
            {drafts} drafts from Autofill. Confirm or Discard.
          </AlertDescription>
          {manager ? (
            <AlertAction>
              <Button size="sm" variant="primary" onClick={() => void bulk('confirm')} data-testid="confirm-drafts">
                Confirm drafts
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void bulk('discard')}>
                Discard drafts
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}
      <ContentCalendar
        month={monthDate(key)}
        onMonthChange={(d) => onMonth(monthKey(d))}
        entries={calEntries}
        pillars={Array.from({ length: 7 }, (_, i) => pillarAt(i))}
        slotsPerDay={2}
        onEntryClick={(ce) => setEntry(entries.find((x) => x.id === ce.id) ?? null)}
        unplaced={tray}
        onMove={manager ? move : undefined}
        moveErrorText={(reason, item) => `Couldn’t move “${item.title}”. ${moveReasonText(reason)}`}
        onUnplacedClick={(item) => {
          const u = trayOf(item.id);
          if (u?.kind === 'idea') onIdea(u.id);
        }}
        actions={
          <>
            <ToggleGroup size="sm" value={[filter]} onValueChange={(x) => x[0] && setFilter(x[0] as typeof filter)} aria-label="Not placed: type">
              <ToggleGroupItem value="all">All</ToggleGroupItem>
              <ToggleGroupItem value="idea">Ideas</ToggleGroupItem>
              <ToggleGroupItem value="edit">Videos</ToggleGroupItem>
            </ToggleGroup>
            {manager ? (
              <>
                <Button size="sm" onClick={() => void bulk('autofill')} data-testid="autofill">
                  Autofill
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setNewIdea(true)} data-testid="new-idea">
                  New idea
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog('pillars')}>
                  Pillars
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog('targets')}>
                  Targets
                </Button>
              </>
            ) : null}
          </>
        }
      />
      {!entries.length ? <Muted data-testid="calendar-empty">Nothing planned in {monthName}.</Muted> : null}
      {entry ? <EntryDialog entry={entry} manager={manager} zernio={zernio} onClose={() => setEntry(null)} onIdea={onIdea} /> : null}
      {newIdea ? (
        <NewIdeaDialog
          onClose={() => setNewIdea(false)}
          onSaved={(id, looks) => {
            setNewIdea(false);
            setLooks(looks);
            onIdea(id);
          }}
        />
      ) : null}
      {dialog === 'pillars' ? <PillarsDialog pillars={v.pillars} onClose={() => setDialog(null)} /> : null}
      {dialog === 'targets' ? <TargetsDialog targets={v.targets} onClose={() => setDialog(null)} /> : null}
      <IdeaSheet id={idea} onClose={() => (onIdea(undefined), setLooks([]))} manager={manager} looks={looks} onOpen={onIdea} />
    </div>
  );
}

/** The entry popover's fields (§3.14): six platform toggles, the time, remove, Talk about this, Post. */
function EntryDialog({ entry, manager, zernio, onClose, onIdea }: { entry: Entry; manager: boolean; zernio: boolean; onClose: () => void; onIdea: (id: string) => void }) {
  const qc = useQueryClient();
  const [platforms, setPlatforms] = React.useState<string[]>(entry.platforms);
  const [time, setTime] = React.useState(entry.time ?? '');
  const [posting, setPosting] = React.useState(false);
  const save = async (body: Parameters<typeof patchEntry>[1]) => {
    try {
      await patchEntry(entry.id, body);
    } catch (e) {
      toast({ title: entryRefusal(e instanceof StudioError ? e.code : undefined, messageOf(e)), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent data-testid="entry-dialog">
        <DialogHeader>
          <DialogTitle>{entry.title}</DialogTitle>
          <DialogDescription>
            {entry.day} · slot {entry.position}
            {entry.draft ? ' · draft' : ''}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <ToggleGroup
            multiple
            size="sm"
            value={platforms}
            onValueChange={(v) => {
              const next = (v as string[]).length ? (v as string[]) : platforms;
              setPlatforms(next);
              if (manager) void save({ platforms: next });
            }}
            aria-label="Platforms"
            disabled={!manager}
          >
            {PLATFORMS.map((p) => (
              <ToggleGroupItem key={p} value={p}>
                {PLATFORM_LABEL[p]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {!zernio ? <Muted>Posted by hand: Zernio is not set up.</Muted> : null}
          <Field>
            <FieldLabel>Time</FieldLabel>
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} onBlur={() => manager && time !== (entry.time ?? '') && void save({ time: time || null })} aria-label="Time" disabled={!manager} />
          </Field>
        </DialogBody>
        <DialogFooter>
          {entry.edit_id ? (
            <Button variant="ghost" render={<Link to="/studio" search={{ about: `edit:${entry.edit_id}` }} />}>
              <MessageSquare /> Talk about this
            </Button>
          ) : entry.idea_id ? (
            <Button variant="ghost" onClick={() => (onIdea(entry.idea_id!), onClose())}>
              Open the idea
            </Button>
          ) : null}
          {manager ? (
            <Button
              variant="ghost"
              onClick={() =>
                void removeEntry(entry.id).then(
                  () => (qc.invalidateQueries({ queryKey: studioKeys.all }), onClose()),
                  (e) => toast({ title: messageOf(e), tone: 'err' }),
                )
              }
            >
              Remove
            </Button>
          ) : null}
          {manager && zernio && entry.edit_id ? (
            <Button variant="primary" onClick={() => setPosting(true)} data-testid="entry-post">
              Post
            </Button>
          ) : null}
        </DialogFooter>
        {posting && entry.edit_id ? <PostDialog open onOpenChange={(o) => (!o ? setPosting(false) : undefined)} editId={entry.edit_id} editName={entry.title} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function PillarsDialog({ pillars, onClose }: { pillars: Pillar[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [days, setDays] = React.useState<Pillar[]>(() => Array.from({ length: 7 }, (_, i) => pillars.find((p) => p.weekday === i) ?? { weekday: i, name: null, colour_token: null, feed: true }));
  const [error, setError] = React.useState<string | null>(null);
  const set = (i: number, p: Partial<Pillar>) => setDays((d) => d.map((x) => (x.weekday === i ? { ...x, ...p } : x)));
  const save = async () => {
    try {
      await savePillars(days);
      void qc.invalidateQueries({ queryKey: studioKeys.all });
      onClose();
    } catch (e) {
      setError(messageOf(e));
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent size="lg" data-testid="pillars-dialog">
        <DialogHeader>
          <DialogTitle>Pillars</DialogTitle>
          <DialogDescription>A theme per weekday; Autofill places matching ideas there.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {days.map((p) => (
            <div key={p.weekday} className="flex flex-wrap items-center gap-3">
              <span className="w-24 text-cap text-g-muted">{WEEKDAYS[p.weekday]}</span>
              <Input value={p.name ?? ''} onChange={(e) => set(p.weekday, { name: e.target.value || null })} maxLength={80} className="max-w-48" aria-label={`${WEEKDAYS[p.weekday]} pillar`} />
              <SwatchGroup
                value={p.colour_token ?? ''}
                onValueChange={(v) => set(p.weekday, { colour_token: String(v) || null })}
                aria-label={`${WEEKDAYS[p.weekday]} colour`}
                size="sm"
                options={TOKENS.map((t) => ({ value: t, color: tokenColor(t), label: t }))}
              />
              <Switch checked={p.feed} onCheckedChange={(c) => set(p.weekday, { feed: c })} size="sm">
                Feed
              </Switch>
            </div>
          ))}
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="primary" onClick={() => void save()}>
            Save pillars
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TargetsDialog({ targets, onClose }: { targets: Record<string, number>; onClose: () => void }) {
  const qc = useQueryClient();
  const [t, setT] = React.useState<Record<string, number>>(() => Object.fromEntries(PLATFORMS.map((p) => [p, targets[p] ?? 0])));
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent data-testid="targets-dialog">
        <DialogHeader>
          <DialogTitle>Targets</DialogTitle>
          <DialogDescription>Posts a week per platform. With a target, the brief shows empty slots.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {PLATFORMS.map((p) => (
            <Field key={p}>
              <FieldLabel>{PLATFORM_LABEL[p]}</FieldLabel>
              <NumberField min={0} max={50} value={t[p] ?? 0} onValueChange={(n) => setT((x) => ({ ...x, [p]: n ?? 0 }))} aria-label={`${PLATFORM_LABEL[p]} posts a week`} />
            </Field>
          ))}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="primary"
            onClick={() =>
              void saveTargets(t).then(
                () => (qc.invalidateQueries({ queryKey: studioKeys.all }), onClose()),
                (e) => toast({ title: messageOf(e), tone: 'err' }),
              )
            }
          >
            Save targets
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The idea sheet (§3.14): its fields, Find angles (Apify plus the model, spend-gated), 3 angle cards, Pick writes the body. */
/** New idea (W09-12): only a title is needed; the same idea answers "You already have this one" with Open, Merge and Keep both. */
function NewIdeaDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string, looks: LooksLike[]) => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = React.useState('');
  const [hook, setHook] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [dup, setDup] = React.useState<Idea | null>(null);
  const save = async (keepBoth = false) => {
    setBusy(true);
    try {
      const r = await captureIdea({ title: title.trim(), hook: hook.trim() || undefined, keep_both: keepBoth || undefined });
      void qc.invalidateQueries({ queryKey: studioKeys.all });
      return r;
    } catch (e) {
      const ex = existingIdea(e);
      if (ex) setDup(ex);
      else toast({ title: messageOf(e), tone: 'err' });
      return null;
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent data-testid="new-idea-dialog">
        <DialogHeader>
          <DialogTitle>New idea</DialogTitle>
          <DialogDescription>Only a title is needed. Tags, the body and the rest can come later.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <Field>
            <FieldLabel>Title</FieldLabel>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus aria-label="Idea title" />
          </Field>
          <Field>
            <FieldLabel>Hook</FieldLabel>
            <Input value={hook} onChange={(e) => setHook(e.target.value)} maxLength={500} aria-label="Idea hook" />
          </Field>
          {dup ? (
            <Card padding="sm" className="flex flex-col gap-2" data-testid="idea-duplicate">
              <span className="text-[13px] text-g-ink">You already have this one: {dup.title}</span>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => onSaved(dup.id, [])}>
                  Open
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  busy={busy}
                  onClick={() =>
                    void save(true).then(async (r) => {
                      if (!r) return;
                      try {
                        const m = await mergeIdea(r.idea.id, dup.id);
                        toast({ title: 'Merged', tone: 'ok', action: { label: 'Undo', onClick: () => void undoAction(m.action_id).then(() => qc.invalidateQueries({ queryKey: studioKeys.all })) } });
                        onSaved(m.idea.id, []);
                      } catch (e) {
                        toast({ title: messageOf(e), tone: 'err' });
                      }
                    })
                  }
                >
                  Merge
                </Button>
                <Button size="sm" variant="outline" busy={busy} onClick={() => void save(true).then((r) => r && onSaved(r.idea.id, r.looks_like))}>
                  Keep both
                </Button>
              </div>
            </Card>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="primary" busy={busy} disabled={!title.trim() || !!dup} onClick={() => void save().then((r) => r && onSaved(r.idea.id, r.looks_like))} data-testid="save-idea">
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Tags (W09-10): free, creatable, more than one; lowercased by the server. */
function TagsField({ value, known, disabled, onChange }: { value: string[]; known: string[]; disabled?: boolean; onChange: (tags: string[]) => void }) {
  const [input, setInput] = React.useState('');
  const typed = input.trim().toLowerCase();
  const items = Array.from(new Set([...known, ...value, ...(typed ? [typed] : [])]));
  return (
    <Combobox
      items={items}
      multiple
      value={value}
      disabled={disabled}
      inputValue={input}
      onInputValueChange={(v: string) => setInput(v)}
      onValueChange={(v) => {
        onChange((v as string[]).slice(0, 20));
        setInput('');
      }}
    >
      <ComboboxInput placeholder="Add tags" aria-label="Tags" chips={<ComboboxChips<string>>{(t) => t}</ComboboxChips>} />
      <ComboboxContent>
        {(t: string) => (
          <ComboboxItem key={t} value={t}>
            {known.includes(t) || value.includes(t) ? t : `Add ${t}`}
          </ComboboxItem>
        )}
      </ComboboxContent>
    </Combobox>
  );
}

const LINK_ROLE: Record<string, string> = { origin: 'Came from', made: 'Made into', reused: 'Made again from', related: 'Related', duplicate_of: 'Same as' };

function IdeaSheet({ id, onClose, manager, looks, onOpen }: { id?: string; onClose: () => void; manager: boolean; looks: LooksLike[]; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const links = useQuery({ ...ideaLinksQuery(id ?? ''), enabled: !!id });
  const ideas = useQuery({ ...ideasQuery, enabled: !!id });
  const status = useStudioStatus();
  const gate = useConfirmGate();
  const it = ideas.data?.items.find((x) => x.id === id);
  const [run, setRun] = React.useState<string | null>(null);
  const [bodyLen, setBodyLen] = React.useState<number | null>(null);
  const angles = useQuery({ ...anglesQuery(id ?? '', run ?? ''), enabled: !!id && !!run, refetchInterval: (x) => (['queued', 'researching', 'writing'].includes(x.state.data?.status ?? 'queued') ? 1000 : false) });
  const apify = status.ready('apify') && status.ready('llm');
  const field = (k: 'title' | 'hook' | 'body' | 'cta' | 'notes', label: string, multi = false) =>
    it ? (
      <Field key={`${k}-${it.updated_at}`}>
        <FieldLabel>{label}</FieldLabel>
        {multi ? (
          <Textarea defaultValue={it[k]} autosize disabled={!manager} onBlur={(e) => e.target.value !== it[k] && void patchIdea(it.id, { [k]: e.target.value }).then(() => qc.invalidateQueries({ queryKey: studioKeys.ideas }))} aria-label={label} />
        ) : (
          <Input defaultValue={it[k]} disabled={!manager} onBlur={(e) => e.target.value !== it[k] && void patchIdea(it.id, { [k]: e.target.value }).then(() => qc.invalidateQueries({ queryKey: studioKeys.ideas }))} aria-label={label} />
        )}
      </Field>
    ) : null;
  return (
    <Sheet open={!!id} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <SheetContent side="right" size={560} className="max-w-full" data-testid="idea-sheet">
        <SheetHeader>
          <SheetTitle>{it?.title ?? 'Idea'}</SheetTitle>
          <SheetDescription>{it ? `${it.type} · ${it.day ?? 'not placed'}` : ' '}</SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-4">
          {ideas.isPending ? <Skeleton lines={4} /> : !it ? <Muted>That idea no longer exists.</Muted> : null}
          {field('title', 'Title')}
          {field('hook', 'Hook', true)}
          {it ? (
            <Field key={`body-${it.updated_at}`}>
              <FieldLabel>Body</FieldLabel>
              <Textarea
                defaultValue={it.body}
                autosize
                maxLength={8000}
                disabled={!manager}
                onChange={(e) => setBodyLen(e.target.value.length)}
                onBlur={(e) => e.target.value !== it.body && void patchIdea(it.id, { body: e.target.value }).then(() => qc.invalidateQueries({ queryKey: studioKeys.ideas }))}
                aria-label="Body"
              />
              <FieldDescription data-testid="body-counter">{(bodyLen ?? it.body.length).toLocaleString('en-US')} / 8,000</FieldDescription>
            </Field>
          ) : null}
          {it ? (
            <Field>
              <FieldLabel>Tags</FieldLabel>
              <TagsField
                value={it.tags}
                known={Array.from(new Set((ideas.data?.items ?? []).flatMap((x) => x.tags)))}
                disabled={!manager}
                onChange={(tags) => void patchIdea(it.id, { tags }).then(() => qc.invalidateQueries({ queryKey: studioKeys.ideas }), (e) => toast({ title: messageOf(e), tone: 'err' }))}
              />
            </Field>
          ) : null}
          {it && looks.length ? (
            <div className="flex flex-wrap items-center gap-1.5" data-testid="looks-like">
              <Muted>Looks like</Muted>
              {looks.map((l) => (
                <Chip key={l.id} size="compact" onClick={() => onOpen(l.id)}>
                  {l.title}
                </Chip>
              ))}
            </div>
          ) : null}
          {field('cta', 'Call to action')}
          {field('notes', 'Notes', true)}
          {it ? (
            <section className="flex flex-col gap-1.5" aria-label="Links" data-testid="idea-links">
              <span className="text-cap uppercase tracking-wider text-g-muted">Links</span>
              {links.data?.items.length ? (
                <ItemGroup>
                  {links.data.items.map((l) => (
                    <Item key={`${l.kind}:${l.ref}:${l.role}`} size="sm" data-testid="idea-link" data-role={l.role}>
                      <ItemContent>
                        <ItemTitle>
                          {LINK_ROLE[l.role] ?? l.role}: {l.title ?? (l.kind === 'lab_idea' ? 'a Content Lab idea' : l.kind === 'thread' ? 'a Studio chat' : l.kind)}
                        </ItemTitle>
                      </ItemContent>
                    </Item>
                  ))}
                </ItemGroup>
              ) : (
                <Muted>Nothing linked yet.</Muted>
              )}
              {manager ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="self-start"
                  onClick={() =>
                    void againIdea(it.id).then(
                      (r) => (toast({ title: 'A new idea from this one', tone: 'ok' }), qc.invalidateQueries({ queryKey: studioKeys.all }), onOpen(r.idea.id)),
                      (e) => toast({ title: messageOf(e), tone: 'err' }),
                    )
                  }
                  data-testid="make-again"
                >
                  Make again
                </Button>
              ) : null}
            </section>
          ) : null}
          {it && manager ? (
            <div className="flex flex-col gap-3" data-depends="apify">
              {!apify && !status.isPending ? <NotSetUp dep="apify">Find angles needs Apify and a model key.</NotSetUp> : null}
              <Button
                size="sm"
                variant="outline"
                className="self-start"
                disabled={!apify}
                disabledReason={apify ? undefined : 'Apify is not set up.'}
                onClick={() =>
                  void gate.run((confirm) => findAngles(it.id, confirm), 'Find angles').then(
                    (r) => r && setRun(r.run_id),
                    (e) => toast({ title: messageOf(e), tone: 'err' }),
                  )
                }
                data-testid="find-angles"
              >
                Find angles
              </Button>
              {run && angles.data ? (
                angles.data.status === 'failed' ? (
                  <ErrorLine>{angles.data.error ?? 'Finding angles failed.'}</ErrorLine>
                ) : angles.data.angles.length ? (
                  <div className="flex flex-col gap-2" data-testid="angles">
                    {angles.data.angles.map((a, i) => (
                      <Card key={a.title} padding="sm" selected={angles.data.picked === i + 1} className="flex flex-col gap-1.5" data-testid="angle">
                        <span className="text-[13px] font-medium text-g-ink">{a.title}</span>
                        <Muted>{a.hook}</Muted>
                        <Muted>{a.why}</Muted>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="self-start"
                          disabled={angles.data.status === 'picked'}
                          onClick={() =>
                            void pickAngle(it.id, run, i + 1).then(
                              () => (toast({ title: 'Angle picked: the body is written', tone: 'ok' }), qc.invalidateQueries({ queryKey: studioKeys.all })),
                              (e) => toast({ title: messageOf(e), tone: 'err' }),
                            )
                          }
                        >
                          Pick
                        </Button>
                      </Card>
                    ))}
                  </div>
                ) : (
                  <Progress value={null} live size="sm" label={angles.data.status === 'writing' ? 'Writing angles' : 'Researching'} />
                )
              ) : null}
              {it.body ? (
                <Badge size="xs" variant="outline" className="self-start" data-testid="idea-has-body">
                  Body written
                </Badge>
              ) : null}
            </div>
          ) : null}
        </SheetBody>
        {gate.dialog}
      </SheetContent>
    </Sheet>
  );
}
