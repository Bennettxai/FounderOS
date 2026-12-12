import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Ask } from '@/components/ui/ask';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Diff } from '@/components/ui/diff';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { InlineCitation } from '@/components/ui/inline-citation';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { LineChart } from '@/components/ui/line-chart';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Ruler } from '@/components/ui/ruler';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Suggestion, Suggestions } from '@/components/ui/suggestion';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { TimelineStrip } from '@/components/ui/timeline-strip';
import { toast } from '@/components/ui/toast';
import { Muted, P } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import {
  addSource,
  askQuery,
  freezePrediction,
  ideaAction,
  labKeys,
  logTest,
  markOutsidePush,
  saveScript,
  setupQuery,
  sheetQuery,
  type EventSheet,
  type LabError,
  type PostSheet,
  type ScriptSheet,
  type SectionEdit,
  type SheetKind,
  type TestSheet,
} from './api';
import { NumStat, NumText } from './common';
import { useLab } from './frame';
import { IdeaDetailCard } from './ideas';
import { useLabNav } from './nav';
import { openSheet } from './search';

/** Widths at 1440 (§3.1): sheets 560, Ask 720; the script editor is centred, max 1200. */
const WIDTH: Record<string, number> = { post: 560, event: 560, idea: 560, test: 560, setup: 560, ask: 720 };

function useClose() {
  const { go } = useLabNav();
  return () => go({}, { closeSheets: true });
}

function SheetFrame({ kind, title, children }: { kind: string; title: string; children: React.ReactNode }) {
  const close = useClose();
  return (
    <Sheet open onOpenChange={(o: boolean) => !o && close()}>
      <SheetContent side="right" size={WIDTH[kind] ?? 560} data-testid={`sheet-${kind}`}>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-3 overflow-y-auto">{children}</SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function useSheet<K extends SheetKind>(kind: K, id: string, ver?: number) {
  const { sample } = useLab();
  return useQuery(sheetQuery(kind, id, { sample: sample ? '1' : undefined, ver }));
}

function Loading() {
  return <Skeleton className="h-64" />;
}

function Failed({ error }: { error: unknown }) {
  return <ErrorLine live>{(error as LabError).message}</ErrorLine>;
}

const EXO = [
  { id: 'collab', label: 'A collab' },
  { id: 'newsletter', label: 'A newsletter' },
  { id: 'paid_boost', label: 'A paid boost' },
  { id: 'big_account_share', label: 'A big account shared it' },
  { id: 'other', label: 'Something else' },
];

function PostSheetView({ v }: { v: PostSheet }) {
  const { writesOff } = useLab();
  const qc = useQueryClient();
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const p = v.post;
  return (
    <>
      <AspectRatio ratio={16 / 9} className="overflow-hidden rounded-md">
        {p.thumb_url ? <img src={p.thumb_url} alt="" className="size-full object-cover" /> : null}
      </AspectRatio>
      <P>{p.caption}</P>
      <NumStat label="Against their normal" num={p.ratio} source="Content Lab measures" />
      {p.interval_text ? <Muted>{p.interval_text}</Muted> : null}
      <P data-testid="z-text">{v.z_text}</P>
      <div className="flex flex-wrap gap-2">
        <Badge size="xs">{`Confidence ${v.confidence}`}</Badge>
        {p.volatility_class ? <Badge size="xs" variant="outline">{p.volatility_class}</Badge> : null}
        {v.outside_push.auto_text ? <Badge size="xs" tone="warn">{v.outside_push.auto_text}</Badge> : null}
      </div>
      {v.checkpoints.length ? (
        <LineChart
          label="Views by age, with the normal band"
          x="age"
          data={v.checkpoints.map((c) => ({ age: c.age_text, views: c.views, low: c.base_lo, high: c.base_hi }))}
          series={[
            { key: 'views', label: 'Views' },
            { key: 'low', label: 'Normal, low' },
            { key: 'high', label: 'Normal, high' },
          ]}
        />
      ) : (
        <Muted>No reads at the checkpoints yet.</Muted>
      )}
      {v.platform_note ? <Muted>{v.platform_note}</Muted> : null}
      {v.outside_push.allowed ? (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={Boolean(writesOff)} title={writesOff ?? undefined} />}>
            {v.outside_push.reason ? `Outside push: ${v.outside_push.reason}` : 'Mark an outside push'}
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {EXO.map((e) => (
              <DropdownMenuItem key={e.id} onClick={() => setReason(e.id)}>
                {e.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <Dialog open={reason !== null} onOpenChange={(o: boolean) => !o && setReason(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark an outside push</DialogTitle>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-3">
            <Muted>The post still counts in your numbers; it leaves pattern mining.</Muted>
            <Field>
              <FieldLabel>Note</FieldLabel>
              <Input value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <Button
              onClick={async () => {
                await markOutsidePush(p.id, reason ?? 'other', note || undefined).catch((e: LabError) => toast({ title: 'Outside push', description: e.message, tone: 'err' }));
                setReason(null);
                void qc.invalidateQueries({ queryKey: labKeys.all });
              }}
            >
              Save
            </Button>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}

function EventSheetView({ v }: { v: EventSheet }) {
  const { writesOff } = useLab();
  const { go } = useLabNav();
  const [angle, setAngle] = useState(v.recommended.angle);
  const [error, setError] = useState<string | null>(null);
  const e = v.event;
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Badge>{`Window ${e.state}`}</Badge>
        <Badge variant="outline">{e.class}</Badge>
        {e.novelty ? <Badge variant="outline">{e.novelty.replace(/_/g, ' ')}</Badge> : null}
      </div>
      {e.reason ? <Muted>{e.reason}</Muted> : null}
      <TimelineStrip label={`${e.name} window`} duration={1} segments={[{ start: 0, end: e.progress, label: e.state, tone: e.state === 'open' ? 'accent' : 'warn' }]} formatValue={() => e.state} />
      <ItemGroup>
        {v.pings.map((p) => (
          <Item key={p.source} size="sm">
            <ItemContent>
              <ItemTitle>{p.source}</ItemTitle>
            </ItemContent>
            <ItemActions>
              <Badge size="xs">{`${String(p.count)} pings`}</Badge>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
      <Table data-testid="event-angles">
        <TableHeader>
          <TableRow>
            <TableHead>Angle</TableHead>
            <TableHead>Taken</TableHead>
            <TableHead>Breakouts</TableHead>
            <TableHead>Median</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {v.angles.map((a) => (
            <TableRow key={a.angle} data-recommended={a.recommended ? 'true' : undefined}>
              <TableCell>{a.label}</TableCell>
              <TableCell>{a.taken ? 'Taken' : 'Untaken'}</TableCell>
              <TableCell>{String(a.breakouts)}</TableCell>
              <TableCell>
                <NumText num={a.median_ratio} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <P>{v.recommended.copy}</P>
      {v.can_make ? (
        <div className="flex items-center gap-2">
          <Select items={v.angles.map((a) => ({ value: a.angle, label: a.label }))} value={angle} onValueChange={(x: unknown) => typeof x === 'string' && setAngle(x)}>
            <SelectTrigger className="w-44" aria-label="Angle">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {v.angles.map((a) => (
                <SelectItem key={a.angle} value={a.angle}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            data-testid="make-this"
            disabled={Boolean(writesOff)}
            title={writesOff ?? undefined}
            onClick={async () => {
              setError(null);
              try {
                const r = (await ideaAction({ action: 'from_event', event_id: e.event_id, angle, confirm: true })) as { idea_id?: string };
                if (r.idea_id) go({ idea: r.idea_id }, { to: '/lab/ideas', closeSheets: true });
              } catch (err) {
                setError((err as LabError).message);
              }
            }}
          >
            Make this
          </Button>
        </div>
      ) : null}
      {error ? <ErrorLine live data-testid="make-error">{error}</ErrorLine> : null}
    </>
  );
}

const BANDS = [
  { id: 'below', label: 'Below your normal' },
  { id: 'normal', label: 'About your normal' },
  { id: 'above', label: 'Above your normal' },
  { id: 'breakout', label: 'A breakout' },
];

/** The script editor (§3.10): centred, sections, versions, rules, diff, judge, freeze; unsaved edits are guarded. */
function ScriptEditor({ id, ver }: { id: string; ver?: number }) {
  const { writesOff } = useLab();
  const { go } = useLabNav();
  const qc = useQueryClient();
  const q = useSheet('script', id, ver);
  const [edit, setEdit] = useState<{ version: number; sections: SectionEdit[] } | null>(null);
  const [guard, setGuard] = useState(false);
  const [staleAt, setStale] = useState<{ version: number; message: string } | null>(null);
  const [band, setBand] = useState('above');
  const v = q.data as ScriptSheet | undefined;
  const base = useMemo(() => v?.sections.map((s) => ({ ...s })) ?? [], [v]);
  // A draft or a stale notice belongs to the version it was made on; a reload drops both.
  const draft = edit && edit.version === v?.version ? edit.sections : null;
  const stale = staleAt && staleAt.version === v?.version ? staleAt.message : null;
  const setDraft = (next: SectionEdit[] | null) => setEdit(next && v ? { version: v.version, sections: next } : null);
  const sections = draft ?? base;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(base);
  const close = () => go({}, { closeSheets: true });
  const tryClose = () => (dirty ? setGuard(true) : close());
  const prev = v && v.versions.length > 1 ? v.versions[v.versions.length - 2] : null;
  return (
    <Dialog open onOpenChange={(o: boolean) => !o && tryClose()}>
      <DialogContent data-testid="sheet-script" className="w-[min(1200px,calc(100vw-48px))] max-w-[1200px]">
        <DialogHeader>
          <DialogTitle>{v ? v.title : 'Script'}</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex max-h-[75vh] flex-col gap-3 overflow-y-auto">
          {q.isPending ? <Loading /> : q.isError ? <Failed error={q.error} /> : null}
          {v ? (
            <>
              <div className="flex flex-wrap gap-2">
                <Badge>{`Version ${v.version}`}</Badge>
                <Badge variant="outline">{v.platform}</Badge>
                {v.frozen ? <Badge tone="accent">{`Your pick frozen: ${v.frozen.band}`}</Badge> : null}
              </div>
              <Tabs value={v ? undefined : 'edit'} defaultValue="edit">
                <TabsList>
                  <TabsTrigger value="edit">Sections</TabsTrigger>
                  <TabsTrigger value="rules">Rules</TabsTrigger>
                  <TabsTrigger value="versions">Versions</TabsTrigger>
                  <TabsTrigger value="judge">Hook judge</TabsTrigger>
                </TabsList>
                <TabsContent value="edit" className="flex flex-col gap-2">
                  {sections.map((s, i) => (
                    <Field key={`${s.type}-${i}`}>
                      <FieldLabel>{s.type}</FieldLabel>
                      <Textarea
                        data-testid="script-section"
                        value={s.spoken}
                        disabled={Boolean(writesOff)}
                        onChange={(e) => {
                          const next = sections.map((x) => ({ ...x }));
                          next[i].spoken = e.target.value;
                          setDraft(next);
                        }}
                      />
                    </Field>
                  ))}
                  {stale ? (
                    <ErrorLine
                      live
                      data-testid="script-stale"
                      action={
                        <Button size="sm" variant="outline" onClick={() => void q.refetch()}>
                          Reload
                        </Button>
                      }
                    >
                      {stale}
                    </ErrorLine>
                  ) : null}
                  <Button
                    data-testid="script-save"
                    disabled={!dirty || Boolean(writesOff)}
                    onClick={async () => {
                      try {
                        await saveScript(id, sections, v.version);
                        setDraft(null);
                        void qc.invalidateQueries({ queryKey: labKeys.all });
                      } catch (e) {
                        const err = e as LabError;
                        if (err.status === 409) setStale({ version: v.version, message: err.message });
                        else toast({ title: 'Save', description: err.message, tone: 'err' });
                      }
                    }}
                  >
                    Save
                  </Button>
                </TabsContent>
                <TabsContent value="rules">
                  <ItemGroup>
                    {v.rules.map((r) => (
                      <Item key={r.id} size="sm">
                        <ItemContent>
                          <ItemTitle>{r.label}</ItemTitle>
                          <ItemDescription>{`${r.detail} (${r.source})`}</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Badge size="xs" tone={r.ok ? 'ok' : r.severity === 'block' ? 'err' : 'warn'}>
                            {r.ok ? 'ok' : r.severity}
                          </Badge>
                        </ItemActions>
                      </Item>
                    ))}
                  </ItemGroup>
                </TabsContent>
                <TabsContent value="versions" className="flex flex-col gap-2">
                  <ItemGroup>
                    {v.versions.map((x) => (
                      <Item key={x.version} size="sm">
                        <ItemContent>
                          <ItemTitle>{`Version ${x.version}`}</ItemTitle>
                          <ItemDescription>{`${x.created_by}${x.model ? `, ${x.model}` : ''}`}</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Button size="sm" variant="ghost" onClick={() => go({ ver: x.version }, { replace: true })}>
                            View
                          </Button>
                        </ItemActions>
                      </Item>
                    ))}
                  </ItemGroup>
                  {prev ? <Diff before={'(previous version)'} after={sections.map((s) => s.spoken).join('\n')} file={`v${prev.version} → v${v.version}`} /> : null}
                </TabsContent>
                <TabsContent value="judge" className="flex flex-col gap-2">
                  {v.judge.map((j) => (
                    <NumStat key={j.variant} label={j.variant} num={j.lean} source="Pairwise hook judge" />
                  ))}
                  {v.judge.length === 0 ? <Muted>No judge run yet.</Muted> : null}
                </TabsContent>
              </Tabs>
              {!v.frozen ? (
                <div className="flex flex-col gap-2" data-testid="freeze-form">
                  <Label>Your pick before it posts</Label>
                  <RadioGroup value={band} onValueChange={(x: unknown) => typeof x === 'string' && setBand(x)}>
                    {BANDS.map((b) => (
                      <RadioGroupItem key={b.id} value={b.id}>
                        {b.label}
                      </RadioGroupItem>
                    ))}
                  </RadioGroup>
                  <Button
                    variant="outline"
                    disabled={Boolean(writesOff)}
                    onClick={async () => {
                      await freezePrediction(id, band, v.version).catch((e: LabError) => toast({ title: 'Freeze', description: e.message, tone: 'err' }));
                      void qc.invalidateQueries({ queryKey: labKeys.all });
                    }}
                  >
                    Freeze my pick
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </DialogBody>
      </DialogContent>
      <AlertDialog open={guard} onOpenChange={setGuard}>
        <AlertDialogContent data-testid="script-guard">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your edits?</AlertDialogTitle>
            <AlertDialogDescription>This script has changes you haven't saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <Button
              data-testid="script-discard"
              onClick={() => {
                setGuard(false);
                close();
              }}
            >
              Discard
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}

function TestSheetView({ v }: { v: TestSheet }) {
  const { writesOff } = useLab();
  const qc = useQueryClient();
  const close = useClose();
  const [hypothesis, setHypothesis] = useState(v.test.hypothesis);
  const [error, setError] = useState<string | null>(null);
  if (v.test.id) {
    return (
      <>
        <P>{v.test.hypothesis}</P>
        <Badge>{v.test.verdict}</Badge>
        <ItemGroup>
          {v.test.arms.map((a) => (
            <Item key={a.label} size="sm">
              <ItemContent>
                <ItemTitle>{a.label}</ItemTitle>
                <ItemDescription>{`${String(a.posts.length)} posts`}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </>
    );
  }
  return (
    <>
      <Field>
        <FieldLabel>Hypothesis</FieldLabel>
        <Input data-testid="test-hypothesis" value={hypothesis} onChange={(e) => setHypothesis(e.target.value)} />
      </Field>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      <Button
        disabled={Boolean(writesOff) || hypothesis.trim().length < 3}
        onClick={async () => {
          try {
            await logTest(hypothesis, v.test.arms);
            void qc.invalidateQueries({ queryKey: labKeys.all });
            close();
          } catch (e) {
            setError((e as LabError).message);
          }
        }}
      >
        Log the test
      </Button>
    </>
  );
}

function AskSheet({ q }: { q: string }) {
  const { sample } = useLab();
  const { go } = useLabNav();
  const [text, setText] = useState(q);
  const r = useQuery(askQuery(q, sample ? '1' : undefined));
  return (
    <>
      <Ask value={text} onValueChange={setText} onSubmit={() => text.trim().length >= 3 && go({ ask: text.trim() }, { replace: true })} label="Ask the Lab" placeholder="What broke out this week?" />
      {r.isPending ? <Loading /> : r.isError ? <Failed error={r.error} /> : null}
      {r.data ? (
        <>
          <P data-testid="ask-answer">{r.data.answer}</P>
          <ItemGroup>
            {r.data.cited.map((c, i) => (
              <Item key={c.post_id} size="sm">
                <ItemContent>
                  <ItemTitle>{`${c.creator}: ${c.ratio_text}`}</ItemTitle>
                  <ItemDescription>{c.caption}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <InlineCitation n={i + 1} onOpen={() => go({ post: c.post_id, ask: undefined })} />
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
          <Suggestions onSelect={(s) => go({ ask: s }, { replace: true })}>
            {r.data.suggestions.map((s) => (
              <Suggestion key={s}>{s}</Suggestion>
            ))}
          </Suggestions>
        </>
      ) : null}
    </>
  );
}

const SETUP_TABS = ['checklist', 'sources', 'schedule', 'spend', 'keys'] as const;
const PLATFORMS = ['instagram', 'tiktok', 'youtube', 'twitter', 'linkedin', 'facebook'];

function SetupSheet({ tab }: { tab: string }) {
  const { sample, writesOff } = useLab();
  const { go } = useLabNav();
  const qc = useQueryClient();
  const s = useQuery(setupQuery(sample ? '1' : undefined));
  const [platform, setPlatform] = useState('instagram');
  const [handle, setHandle] = useState('');
  const [kind, setKind] = useState('owned');
  const [error, setError] = useState<string | null>(null);
  if (s.isPending) return <Loading />;
  if (s.isError) return <Failed error={s.error} />;
  const view = s.data.view;
  const spend = s.data.spend;
  return (
    <Tabs value={tab} onValueChange={(x: unknown) => typeof x === 'string' && go({ setup: x as never }, { replace: true })}>
      <TabsList>
        {SETUP_TABS.map((t) => (
          <TabsTrigger key={t} value={t}>
            {t[0].toUpperCase() + t.slice(1)}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="checklist">
        <ItemGroup data-testid="checklist">
          {view.checklist.map((c) => (
            <Item key={c.id} size="sm" data-done={c.done ? 'true' : 'false'}>
              <ItemContent>
                <ItemTitle>{c.label}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <Badge size="xs" tone={c.done ? 'ok' : 'neutral'}>
                  {c.done ? 'Done' : 'To do'}
                </Badge>
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      </TabsContent>
      <TabsContent value="sources" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <Select value={platform} onValueChange={(x: unknown) => typeof x === 'string' && setPlatform(x)}>
            <SelectTrigger className="w-32" aria-label="Platform">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PLATFORMS.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input className="w-40" aria-label="Handle" data-testid="source-handle" placeholder="@handle" value={handle} onChange={(e) => setHandle(e.target.value)} />
          <Select items={[{ value: 'owned', label: 'Yours' }, { value: 'tracked', label: 'Tracked' }, { value: 'watch', label: 'Watch' }]} value={kind} onValueChange={(x: unknown) => typeof x === 'string' && setKind(x)}>
            <SelectTrigger className="w-32" aria-label="Kind">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="owned">Yours</SelectItem>
              <SelectItem value="tracked">Tracked</SelectItem>
              <SelectItem value="watch">Watch</SelectItem>
            </SelectContent>
          </Select>
          <Button
            data-testid="source-add"
            disabled={sample || !handle.trim()}
            title={sample ? 'Sample data is a read-only preview. Connect Apify to work on real data.' : undefined}
            onClick={async () => {
              setError(null);
              try {
                await addSource({ platform, handle, kind });
                setHandle('');
                void qc.invalidateQueries({ queryKey: labKeys.all });
              } catch (e) {
                setError((e as LabError).message);
              }
            }}
          >
            Add
          </Button>
        </div>
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
        <Table data-testid="sources">
          <TableHeader>
            <TableRow>
              <TableHead>Source</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Posts</TableHead>
              <TableHead>Swing</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.sources.map((x) => (
              <TableRow key={x.id}>
                <TableCell>{`${x.platform} ${x.handle}`}</TableCell>
                <TableCell>{x.paused ? `${x.kind}, paused` : x.kind}</TableCell>
                <TableCell>{String(x.posts)}</TableCell>
                <TableCell>{x.volatility_class ?? ''}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {view.sources.length === 0 ? <Muted>No sources yet. The first run reads your last 30 posts per account.</Muted> : null}
      </TabsContent>
      <TabsContent value="schedule">
        <ItemGroup>
          {view.schedule.map((j) => (
            <Item key={j.job} size="sm">
              <ItemContent>
                <ItemTitle>{j.label}</ItemTitle>
                <ItemDescription>{j.money ? `Scheduled by FounderOS on the ${j.line} line` : 'Free, run by the Lab service'}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch checked={j.enabled} disabled={j.money || Boolean(writesOff)} aria-label={j.label} />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      </TabsContent>
      <TabsContent value="spend" className="flex flex-col gap-3" data-testid="spend">
        <Muted>{spend.run_max_text}</Muted>
        <Muted>{spend.live_text}</Muted>
        {spend.lines
          .filter((l) => l.enabled)
          .map((l) => (
            <Ruler key={l.line} label={l.line} value={l.used_cents + l.reserved_cents} max={Math.max(1, l.cap_cents)} limit={Math.round((l.cap_cents * l.thin_at_pct) / 100)} format={() => l.text} tone={l.capped ? 'over' : l.thinned ? 'warn' : 'accent'} />
          ))}
      </TabsContent>
      <TabsContent value="keys">
        <ItemGroup data-testid="keys">
          {view.keys.map((k) => (
            <Item key={k.id} size="sm">
              <ItemContent>
                <ItemTitle>{k.label}</ItemTitle>
                <ItemDescription>{k.detail ?? ''}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Badge size="xs" tone={k.state === 'live' ? 'ok' : k.state === 'error' ? 'err' : 'neutral'}>
                  {k.state === 'live' ? 'Live' : k.state === 'error' ? 'Error' : k.state === 'key_saved' ? 'Key saved' : 'Not set up'}
                </Badge>
                {k.state !== 'live' ? <SetupLink slug={k.setup.split('#')[1] ?? 'contentlab'} /> : null}
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      </TabsContent>
    </Tabs>
  );
}

function KindSheet({ kind, id }: { kind: 'post' | 'event' | 'idea' | 'test'; id: string }) {
  const q = useSheet(kind, id);
  const title = { post: 'Post', event: 'Launch', idea: 'Idea', test: id === 'new' ? 'Log a test' : 'Test' }[kind];
  return (
    <SheetFrame kind={kind} title={title}>
      {q.isPending ? <Loading /> : q.isError ? <Failed error={q.error} /> : null}
      {q.data && kind === 'post' ? <PostSheetView v={q.data as PostSheet} /> : null}
      {q.data && kind === 'event' ? <EventSheetView v={q.data as EventSheet} /> : null}
      {q.data && kind === 'idea' ? <IdeaDetailCard d={(q.data as { idea: Parameters<typeof IdeaDetailCard>[0]['d'] }).idea} /> : null}
      {q.data && kind === 'test' ? <TestSheetView v={q.data as TestSheet} /> : null}
    </SheetFrame>
  );
}

/** The one open sheet, by precedence (§3.1): script, test, event, idea, post, ask, setup. */
export function LabSheets() {
  const { search, pathname } = useLabNav();
  const s = openSheet(search, pathname);
  if (!s) return null;
  switch (s.kind) {
    case 'script':
      return <ScriptEditor id={s.arg} ver={search.ver} />;
    case 'ask':
      return (
        <SheetFrame kind="ask" title="Ask the Lab">
          <AskSheet q={s.arg} />
        </SheetFrame>
      );
    case 'setup':
      return (
        <SheetFrame kind="setup" title="Setup">
          <SetupSheet tab={s.arg} />
        </SheetFrame>
      );
    default:
      return <KindSheet kind={s.kind} id={s.arg} />;
  }
}
