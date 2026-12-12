import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DotCloud } from '@/components/ui/dot-cloud';
import { DotNumber } from '@/components/ui/dot-number';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { InlineCitation } from '@/components/ui/inline-citation';
import { Input } from '@/components/ui/input';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { Muted, P } from '@/components/ui/typography';
import { setChatDockOpen } from '@/lib/chat-dock';
import { ideaAction, labKeys, newKey, pageQuery, sendToStudio, setIdeaState, type IdeasView, type LabError } from './api';
import { LabPage } from './common';
import { useLab } from './frame';
import { useLabNav } from './nav';
import { pageFilters, type LabSearch } from './search';
import { notConfigured, NotConfiguredNote } from './sections';

type Detail = NonNullable<IdeasView['selected']>;

const ANGLES = [
  { id: 'first_look', label: 'First look' },
  { id: 'real_examples', label: 'Real examples' },
  { id: 'hours_spent', label: 'Hours spent' },
  { id: 'comparison', label: 'Comparison' },
  { id: 'how_to', label: 'How to' },
  { id: 'money', label: 'Money' },
  { id: 'drama', label: 'Drama' },
  { id: 'other', label: 'Other' },
];

function SendToStudio({ d }: { d: Detail }) {
  const { writesOff } = useLab();
  const qc = useQueryClient();
  const key = useRef(newKey());
  const [busy, setBusy] = useState(false);
  const [justSent, setSent] = useState<string | null>(null);
  const sent = justSent ?? d.studio.studio_idea_id;
  if (d.studio.state === 'studio_off') {
    return (
      <Button variant="outline" disabled title={d.studio.text} data-testid="send-to-studio">
        Send to Studio
      </Button>
    );
  }
  if (sent) {
    return (
      <a href={`/studio/calendar?idea=${encodeURIComponent(sent)}`} data-testid="sent-to-studio" className="text-body underline">
        Sent to Studio
      </a>
    );
  }
  return (
    <Button
      variant="outline"
      data-testid="send-to-studio"
      disabled={busy || Boolean(writesOff)}
      title={writesOff ?? undefined}
      onClick={async () => {
        setBusy(true);
        try {
          // One key per idea: a double click returns the same Studio idea.
          const r = await sendToStudio(d.idea_id, key.current);
          setSent(r.studio_idea_id);
          void qc.invalidateQueries({ queryKey: labKeys.all });
        } catch (e) {
          toast({ title: 'Send to Studio', description: (e as LabError).message, tone: 'err' });
        } finally {
          setBusy(false);
        }
      }}
    >
      Send to Studio
    </Button>
  );
}

export function IdeaDetailCard({ d }: { d: Detail }) {
  const { writesOff } = useLab();
  const { go } = useLabNav();
  const qc = useQueryClient();
  return (
    <Card data-testid="idea-detail" className="h-full">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <CardTitle className="text-[28px] font-light leading-tight">{d.title}</CardTitle>
        <Badge variant="outline" data-testid="studio-chip" data-state={d.studio.state}>
          {d.studio.state === 'studio_off' ? 'Studio switched off' : d.studio.text}
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Badge>{d.angle}</Badge>
          {d.target_shape ? <Badge variant="outline">{d.target_shape}</Badge> : null}
          <Chip disabled title={d.prediction.text} data-testid="prediction-chip">
            {d.prediction.shown ? d.prediction.text : 'No prediction shown'}
          </Chip>
        </div>
        {d.tension ? (
          <div>
            <Muted>People believe</Muted>
            <P>{d.tension.belief}</P>
            <Muted>The reframe</Muted>
            <P>{d.tension.reframe}</P>
          </div>
        ) : null}
        {!d.prediction.shown ? <Muted>{d.prediction.text}</Muted> : null}
        <Tabs defaultValue="hooks">
          <TabsList>
            <TabsTrigger value="hooks">Hooks</TabsTrigger>
            <TabsTrigger value="variants">Variants</TabsTrigger>
            <TabsTrigger value="grounding">Grounding</TabsTrigger>
          </TabsList>
          <TabsContent value="hooks">
            <ItemGroup>
              {d.hook_recs.map((h) => (
                <Item key={h} size="sm">
                  <ItemContent>
                    <ItemTitle>{h}</ItemTitle>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          </TabsContent>
          <TabsContent value="variants">
            <ItemGroup>
              {d.variants.map((h) => (
                <Item key={h} size="sm">
                  <ItemContent>
                    <ItemTitle>{h}</ItemTitle>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          </TabsContent>
          <TabsContent value="grounding">
            <ItemGroup data-testid="grounding">
              {d.grounding.map((g, i) => (
                <Item key={g.post_id} size="sm">
                  <ItemContent>
                    <HoverCard>
                      <HoverCardTrigger render={<span className="text-body" />}>{`${g.creator}: ${g.ratio_text}`}</HoverCardTrigger>
                      <HoverCardContent>{g.caption}</HoverCardContent>
                    </HoverCard>
                    <ItemDescription>
                      <InlineCitation n={i + 1} source={g.post_url ? { n: i + 1, title: g.caption || g.creator, uri: g.post_url, kind: 'web' } : undefined} onOpen={() => go({ post: g.post_id })} />
                    </ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          </TabsContent>
        </Tabs>
        <ButtonGroup>
          <Button disabled={Boolean(writesOff)} title={writesOff ?? undefined} onClick={() => (d.script_id ? go({ script: d.script_id }) : toast({ title: 'Write script', description: 'Writing a script makes one model call on the llm.generation line. Ask the Content Lab agent, or use the Lab API.' }))}>
            {d.script_id ? 'Open script' : 'Write script'}
          </Button>
          <SendToStudio d={d} />
          <Button
            variant="outline"
            onClick={() => {
              setChatDockOpen(true);
            }}
          >
            Ask in chat
          </Button>
          <Button
            variant="ghost"
            disabled={Boolean(writesOff)}
            onClick={async () => {
              await setIdeaState(d.idea_id, 'dismissed').catch((e: LabError) => toast({ title: 'Dismiss', description: e.message, tone: 'err' }));
              void qc.invalidateQueries({ queryKey: labKeys.all });
            }}
          >
            Dismiss
          </Button>
        </ButtonGroup>
      </CardContent>
    </Card>
  );
}

function NewIdea({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  // The events an idea can hang on are the Radar's lanes.
  const radar = useQuery({ ...pageQuery('radar', {}), enabled: open });
  const events = (radar.data?.lanes ?? []).map((l) => ({ id: l.event_id, name: l.name }));
  const [title, setTitle] = useState('');
  const [angle, setAngle] = useState('how_to');
  const [eventId, setEventId] = useState<string>('none');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await ideaAction({ action: 'create', title, angle, event_id: eventId === 'none' ? undefined : eventId, notes: notes || undefined });
      void qc.invalidateQueries({ queryKey: labKeys.all });
      onOpenChange(false);
    } catch (e) {
      // The grounding rule answers inline (422): "Found 1 breakout on this angle. An idea needs 2 to be grounded."
      setError((e as LabError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="new-idea">
        <DialogHeader>
          <DialogTitle>New idea</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <Field>
            <FieldLabel>Title</FieldLabel>
            <Input data-testid="new-idea-title" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel>Angle</FieldLabel>
            <Select items={ANGLES.map((a) => ({ value: a.id, label: a.label }))} value={angle} onValueChange={(x: unknown) => typeof x === 'string' && setAngle(x)}>
              <SelectTrigger data-testid="new-idea-angle">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ANGLES.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel>Event (optional)</FieldLabel>
            <Select items={[{ value: 'none', label: 'No event' }, ...events.map((e) => ({ value: e.id, label: e.name }))]} value={eventId} onValueChange={(x: unknown) => typeof x === 'string' && setEventId(x)}>
              <SelectTrigger data-testid="new-idea-event">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No event</SelectItem>
                {events.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    {e.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel>Notes</FieldLabel>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          {error ? (
            <ErrorLine live data-testid="new-idea-error">
              {error}
            </ErrorLine>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button data-testid="new-idea-save" disabled={busy || title.trim().length < 3} onClick={save}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Ideas({ v, search }: { v: IdeasView; search: LabSearch }) {
  const { writesOff } = useLab();
  const { go } = useLabNav();
  const qc = useQueryClient();
  const [generate, setGenerate] = useState(false);
  // The frame's New idea lands here with ?new=1, also when Ideas is already open; closing drops the param.
  const [opened, setOpened] = useState(false);
  const newOpen = opened || search.new === 1;
  const setNewOpen = (o: boolean) => {
    setOpened(o);
    if (!o && search.new === 1) go({ new: undefined }, { replace: true });
  };
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      const r = (await ideaAction({ action: 'generate', confirm: true })) as { kept?: string[]; candidates?: number };
      setResult(`Kept ${r.kept?.length ?? 0} of ${r.candidates ?? 0}.`);
      void qc.invalidateQueries({ queryKey: labKeys.all });
      setGenerate(false);
    } catch (e) {
      toast({ title: 'Generate ideas', description: (e as LabError).message, tone: 'err' });
    } finally {
      setBusy(false);
    }
  };
  const listNc = notConfigured(v, 'list');
  const detailNc = notConfigured(v, 'detail');
  return (
    <div className="lab-body" data-testid="lab-ideas">
      <div className="lab-ideas-panes">
      <ResizablePanelGroup direction="horizontal" className="min-h-[640px]">
        <ResizablePanel defaultSize={37} minSize={35} maxSize={48}>
          <div className="lab-pane">
          <Card data-layout="lab-ideas.list" data-testid="ideas-list" className="flex h-full min-w-0 flex-col gap-3">
            {listNc ? (
              <NotConfiguredNote slug={listNc} />
            ) : (
              <div className="flex min-w-0 flex-wrap items-center gap-3" data-depends="apify">
                <DotNumber value={v.spread.pct.value === null ? null : v.spread.pct.text} label={v.spread.text} size={4} />
                <DotCloud total={v.spread.pct.value === null ? null : 100} lit={v.spread.pct.value} label={v.spread.text} dot={3} className="w-full min-w-0 max-w-[120px]" />
              </div>
            )}
            <span data-testid="spread-line" className="text-cap text-g-muted" data-depends="apify">
              {v.spread.text}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" data-testid="generate" disabled={!v.generate.enabled || Boolean(writesOff)} title={writesOff ?? undefined} onClick={() => setGenerate(true)}>
                Generate ideas
              </Button>
              <Button size="sm" variant="outline" disabled={Boolean(writesOff)} onClick={() => setNewOpen(true)}>
                New idea
              </Button>
              {result ? <Badge data-testid="generate-result">{result}</Badge> : null}
            </div>
            <Muted>{v.generate.text}</Muted>
            <ScrollArea className="min-h-0 flex-1 pr-2">
              {v.groups.map((g) => (
                <Collapsible key={g.id} defaultOpen={g.items.length > 0 && g.id !== 'dismissed' && g.id !== 'used'}>
                  <CollapsibleTrigger data-testid={`group-${g.id}`}>{g.items.length ? `${g.label} · ${g.items.length}` : g.label}</CollapsibleTrigger>
                  <CollapsibleContent>
                    <ItemGroup>
                      {g.items.map((i) => (
                        <Item key={i.idea_id} size="sm" data-testid="idea-row" data-selected={v.selected?.idea_id === i.idea_id ? 'true' : undefined} onClick={() => go({ idea: i.idea_id }, { replace: true })} className="cursor-pointer">
                          <ItemContent>
                            <ItemTitle>{i.title}</ItemTitle>
                            <ItemDescription>{[i.angle, i.window_text, i.grounded, i.sent_to_studio ? 'sent to Studio' : null].filter(Boolean).join(' · ')}</ItemDescription>
                          </ItemContent>
                        </Item>
                      ))}
                    </ItemGroup>
                  </CollapsibleContent>
                </Collapsible>
              ))}
            </ScrollArea>
          </Card>
          </div>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize={63}>
          <div className="lab-pane">
          <div data-layout="lab-ideas.detail" className="h-full min-w-0">
            {detailNc ? (
              <Card className="h-full">
                <NotConfiguredNote slug={detailNc} />
              </Card>
            ) : v.selected ? (
              <IdeaDetailCard d={v.selected} />
            ) : (
              <Card className="h-full" data-testid="idea-empty">
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>Pick an idea</EmptyTitle>
                    <EmptyDescription>Its tension, hooks, grounding posts and Send to Studio show here.</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              </Card>
            )}
          </div>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
      </div>
      <AlertDialog open={generate} onOpenChange={setGenerate}>
        <AlertDialogContent data-testid="generate-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Generate ideas</AlertDialogTitle>
            <AlertDialogDescription>Writes 24, keeps the 10 most different. It makes 3 model calls on the llm.generation line.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button data-testid="generate-confirm" disabled={busy} onClick={run}>
              Confirm
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <NewIdea open={newOpen} onOpenChange={setNewOpen} />
    </div>
  );
}

export function IdeasScreen({ search }: { search: LabSearch }) {
  return (
    <LabPage name="ideas" filters={pageFilters(search, ['idea', 'group'])} title="Content Lab: Ideas">
      {(v) => <Ideas v={v} search={search} />}
    </LabPage>
  );
}
