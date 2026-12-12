import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { MessageSquare, RefreshCw, Trash2, Upload } from 'lucide-react';
import { MediaLibrary, type MediaItem } from '@/components/media-library';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Bar } from '@/components/ui/bar';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Card } from '@/components/ui/card';
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious } from '@/components/ui/carousel';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Stat } from '@/components/ui/stat';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import { addSource, applyPlan, approvalOf, assignClips, dumpQuery, editPlan, footageQuery, footageStatusQuery, makePlan, photosQuery, removeSource, scanSource, shootsQuery, shotQuery, sourcesQuery, studioKeys, undoPlan, uploadFile, type DumpPlan, type FootageFilter, type ShotHit, type Source } from './api';
import { BeginEditDialog, type BeginShot } from './begin-edit';
import { useSheet } from './nav';
import { age, clock } from './model';
import { StudioPlayer } from './player';
import { Forbidden, NotSetUp, StudioErrorLine, atLeast, messageOf, useStudioRole, useStudioStatus } from './states';

export const FOOTAGE_TABS = ['search', 'sources', 'dump', 'ingest'] as const;
export type FootageTab = (typeof FOOTAGE_TABS)[number];

/** Facets from the taxonomy (internal/founderos/studio/taxonomy.json); no people, no faces (SPEC Q7). */
const FACETS: { facet: keyof FootageFilter; values: string[] }[] = [
  { facet: 'time_of_day', values: ['sunrise', 'morning', 'midday', 'afternoon', 'golden hour', 'sunset', 'blue hour', 'night'] },
  { facet: 'setting', values: ['indoor', 'outdoor', 'vehicle', 'on water', 'aerial'] },
  { facet: 'shot_type', values: ['wide', 'medium', 'close-up', 'drone', 'selfie', 'POV', 'talking head'] },
  { facet: 'energy', values: ['calm', 'upbeat', 'hype'] },
  { facet: 'orientation', values: ['portrait', 'landscape'] },
];

/** Footage (§3.12, manager+): Search, Sources, Dump and Ingest. */
export function FootageScreen({ tab, shot, onTab, onShot }: { tab: FootageTab; shot?: string; onTab: (t: FootageTab) => void; onShot: (id: string | undefined) => void }) {
  const { role, isPending } = useStudioRole();
  if (isPending) return <Skeleton lines={4} />;
  if (role && !atLeast(role, 'manager')) return <Forbidden what="Footage" />;
  return (
    <div className="flex flex-col gap-4" data-testid="footage">
      <Tabs value={tab} onValueChange={(v) => onTab(v as FootageTab)} variant="line">
        <TabsList aria-label="Footage">
          <TabsTrigger value="search">Search</TabsTrigger>
          <TabsTrigger value="sources">Sources</TabsTrigger>
          <TabsTrigger value="dump">Dump</TabsTrigger>
          <TabsTrigger value="ingest">Ingest</TabsTrigger>
        </TabsList>
        <TabsContent value="search">
          <SearchTab onShot={(id) => onShot(id)} onSources={() => onTab('sources')} />
        </TabsContent>
        <TabsContent value="sources">
          <SourcesTab />
        </TabsContent>
        <TabsContent value="dump">
          <DumpTab />
        </TabsContent>
        <TabsContent value="ingest">
          <IngestTab />
        </TabsContent>
      </Tabs>
      <ShotSheet id={shot} onClose={() => onShot(undefined)} />
    </div>
  );
}

function SearchTab({ onShot, onSources }: { onShot: (id: string) => void; onSources: () => void }) {
  const [q, setQ] = React.useState('');
  const [kind, setKind] = React.useState<'videos' | 'photos'>('videos');
  const [filter, setFilter] = React.useState<FootageFilter>({});
  const [selected, setSelected] = React.useState<string[]>([]);
  const [begin, setBegin] = React.useState(false);
  const status = useQuery(footageStatusQuery);
  const sheet = useSheet();
  const f = { ...filter, q: q.trim() || undefined };
  const videos = useQuery({ ...footageQuery(f), enabled: kind === 'videos' });
  const photos = useQuery({ ...photosQuery(f), enabled: kind === 'photos' });
  const res = kind === 'videos' ? videos : photos;
  const hits = videos.data?.items ?? [];
  useScreenContext({
    title: 'Footage',
    summary: `Query "${q}". Facets ${JSON.stringify(filter)}. ${kind === 'videos' ? `${hits.length} shots` : `${photos.data?.items.length ?? 0} photos`}. Mode ${res.data?.mode ?? 'unknown'}.`,
    selectedIds: selected.map((s) => `shot:${s}`),
    quickActions: [{ label: 'Use these shots in an edit', prompt: 'Use these shots in an edit' }],
  });
  if (status.isPending) return <Skeleton lines={4} />;
  if (status.error) return <StudioErrorLine error={status.error} onRetry={() => void status.refetch()} />;
  // Nothing indexed keeps the search layout (W09-55, §3.3): the field, the chips and the grid stay, and the grid says why it's empty.
  const nothing = status.data.clips === 0 && status.data.photos === 0;
  const items: MediaItem[] =
    kind === 'videos'
      ? hits.map((h) => ({ id: h.shot_id, kind: 'video', title: h.shoot_title ?? h.filename, thumb: h.thumb_url ?? undefined, duration: clock(h.t_out_ms - h.t_in_ms), caption: h.caption ?? 'Not tagged yet', chips: [h.time_of_day, h.setting, ...(h.tags?.shot_type ?? [])].filter(Boolean) as string[] }))
      : (photos.data?.items ?? []).map((p) => ({ id: p.photo_id, kind: 'photo', title: p.caption ?? 'Photo', thumb: p.thumb_url ?? undefined, caption: p.caption ?? 'Not tagged yet', ratio: 1 }));
  const facets = FACETS.flatMap((g) => g.values.map((v) => ({ id: `${g.facet}:${v}`, label: v, active: filter[g.facet] === v })));
  const shotsPicked: BeginShot[] = selected.map((id) => hits.find((h) => h.shot_id === id)).filter((h): h is ShotHit => !!h).map((h) => ({ shot_id: h.shot_id, label: `${h.shoot_title ?? h.filename} ${clock(h.t_in_ms)}` }));
  const shootIds = [...new Set(selected.map((id) => hits.find((h) => h.shot_id === id)?.shoot_id).filter((x): x is string => !!x))];
  return (
    <div className="flex flex-col gap-3" data-region="studio.footage.search" data-testid="footage-search">
      {!status.data.index_footage ? (
        <Alert data-testid="index-off">
          <AlertDescription>Indexing is off. Footage lists by shoot, date and file name only.</AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={() => sheet('settings')}>
              Settings
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {res.data?.mode === 'keyword' ? (
          <Badge variant="outline" data-testid="keyword-badge">
            Keyword search
          </Badge>
        ) : null}
        {selected.length ? (
          <Button size="sm" variant="primary" onClick={() => setBegin(true)} data-testid="footage-begin">
            Begin edit with {selected.length} {selected.length === 1 ? 'shot' : 'shots'}
          </Button>
        ) : null}
      </div>
      {res.error ? <StudioErrorLine error={res.error} onRetry={() => void res.refetch()} /> : null}
      <MediaLibrary
        label="Footage"
        items={items}
        loading={res.isPending}
        query={q}
        onQueryChange={setQ}
        kinds={[
          { value: 'videos', label: 'Videos' },
          { value: 'photos', label: 'Photos' },
        ]}
        kind={kind}
        onKindChange={(k) => (setKind(k as 'videos' | 'photos'), setSelected([]))}
        facets={facets}
        onFacetToggle={(id) => {
          const [facet, value] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)] as [keyof FootageFilter, string];
          setFilter((cur) => ({ ...cur, [facet]: cur[facet] === value ? undefined : value }));
        }}
        selectable={kind === 'videos'}
        selected={selected}
        onSelectedChange={setSelected}
        onOpen={(it) => (kind === 'videos' ? onShot(it.id) : undefined)}
        emptyText={nothing ? 'No footage indexed yet. Add a source.' : 'No shots match'}
        emptyDescription={
          nothing ? (
            <span className="inline-flex" data-testid="footage-empty">
              <Button size="sm" variant="outline" onClick={onSources}>
                Sources
              </Button>
            </span>
          ) : undefined
        }
      />
      {begin ? <BeginEditDialog open onOpenChange={(o) => (!o ? setBegin(false) : undefined)} shootIds={shootIds} shots={shotsPicked} /> : null}
    </div>
  );
}

/** The shot sheet (§3.12): keyframes, the playable clip, tags with their source and confidence, the transcript, neighbours. */
function ShotSheet({ id, onClose }: { id?: string; onClose: () => void }) {
  const q = useQuery({ ...shotQuery(id ?? ''), enabled: !!id });
  const navigate = useNavigate();
  const [begin, setBegin] = React.useState(false);
  const d = q.data;
  const sources = (d?.tag_sources ?? {}) as Record<string, { source?: string; confidence?: number }>;
  return (
    <Sheet open={!!id} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <SheetContent side="right" size={560} className="max-w-full" data-testid="shot-sheet">
        <SheetHeader>
          <SheetTitle>{d?.shot.caption ?? 'Shot'}</SheetTitle>
          <SheetDescription>{d ? `${d.clip.filename} · ${clock(d.shot.t_in_ms)} to ${clock(d.shot.t_out_ms)}` : ' '}</SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-4">
          {q.isPending && id ? <Skeleton lines={5} /> : q.error ? <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} /> : null}
          {d ? (
            <>
              {d.clip_url ? <StudioPlayer src={d.clip_url} range={{ in: d.shot.t_in_ms, out: d.shot.t_out_ms }} seekTo={{ at: d.shot.t_in_ms, nonce: 1 }} label={d.clip.filename} /> : <Muted>Media not available: the clip has no file to play.</Muted>}
              {d.keyframe_urls.length ? (
                <Carousel aria-label="Keyframes">
                  <CarouselContent>
                    {d.keyframe_urls.map((u, i) => (
                      <CarouselItem key={u} className="basis-1/3">
                        <img src={u} alt={`Keyframe ${i + 1}`} className="w-full rounded-[8px]" />
                      </CarouselItem>
                    ))}
                  </CarouselContent>
                  <CarouselPrevious />
                  <CarouselNext />
                </Carousel>
              ) : null}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Tag</TableHead>
                    <TableHead>Value</TableHead>
                    <TableHead>Source</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {Object.entries(d.shot.tags ?? {}).map(([facet, values]) => (
                    <TableRow key={facet}>
                      <TableCell>{facet}</TableCell>
                      <TableCell>{values.join(', ')}</TableCell>
                      <TableCell>
                        {sources[facet]?.source ?? 'Not reported'}
                        {sources[facet]?.confidence != null ? ` · ${Math.round(sources[facet]!.confidence! * 100)}%` : ''}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {!d.shot.tagged_at ? <Badge variant="outline">Not tagged yet</Badge> : null}
              {d.transcript ? <p className="m-0 text-cap text-g-muted">{d.transcript}</p> : null}
              {d.neighbours.length ? <Muted>{d.neighbours.length} neighbouring shots in this clip.</Muted> : null}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={() => void navigate({ to: '/studio', search: { about: `shot:${d.shot.id}` } })}>
                  <MessageSquare /> Talk about this
                </Button>
                <Button size="sm" variant="primary" onClick={() => setBegin(true)}>
                  Use in an edit
                </Button>
              </div>
              {begin ? <BeginEditDialog open onOpenChange={(o) => (!o ? setBegin(false) : undefined)} shootIds={d.clip.shoot_id ? [d.clip.shoot_id] : []} shots={[{ shot_id: d.shot.id, label: `${d.clip.filename} ${clock(d.shot.t_in_ms)}` }]} /> : null}
            </>
          ) : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

// ---- sources ----

function SourcesTab() {
  const qc = useQueryClient();
  const q = useQuery(sourcesQuery);
  const status = useStudioStatus();
  const { role } = useStudioRole();
  const [adding, setAdding] = React.useState(false);
  const [uploads, setUploads] = React.useState<{ name: string; done: number; total: number; error?: string }[]>([]);
  const drive = status.ready('google_drive');
  const admin = atLeast(role, 'admin');
  const upload = async (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) {
      setUploads((u) => [...u, { name: f.name, done: 0, total: 1 }]);
      try {
        await uploadFile(f, 'footage', (done, total) => setUploads((u) => u.map((x) => (x.name === f.name ? { ...x, done, total } : x))));
      } catch (e) {
        setUploads((u) => u.map((x) => (x.name === f.name ? { ...x, error: messageOf(e) } : x)));
      }
    }
    void qc.invalidateQueries({ queryKey: studioKeys.all });
  };
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      const out = await fn();
      toast({ title: approvalOf(out) ? 'Waiting for approval' : done, tone: 'ok' });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  return (
    <div className="flex flex-col gap-4" data-testid="sources-tab">
      {!drive && !status.isPending ? <NotSetUp dep="google_drive" /> : null}
      <div className="flex flex-wrap gap-2">
        {admin ? (
          <Button size="sm" variant="primary" disabled={!drive} disabledReason={drive ? undefined : 'Google Drive is not set up.'} onClick={() => setAdding(true)} data-testid="add-folder">
            Add Drive folder
          </Button>
        ) : null}
        <Button size="sm" variant="outline" render={<label />} data-testid="upload-footage">
          <Upload /> Upload footage
          <input type="file" multiple accept="video/*,image/*" className="sr-only" onChange={(e) => void upload(e.target.files)} data-testid="upload-input" />
        </Button>
      </div>
      {uploads.length ? (
        <div className="flex flex-col gap-2" data-testid="uploads">
          {uploads.map((u) => (
            <div key={u.name} className="flex flex-col gap-1">
              <Progress value={Math.round((u.done / Math.max(1, u.total)) * 100)} tone={u.error ? 'err' : u.done === u.total ? 'ok' : 'accent'} size="sm" label={u.name} />
              {u.error ? <ErrorLine>{u.error}</ErrorLine> : null}
            </div>
          ))}
        </div>
      ) : null}
      {q.isPending ? (
        <Skeleton lines={3} />
      ) : q.error ? (
        <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.items.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Files</TableHead>
              <TableHead>Photos</TableHead>
              <TableHead>Level</TableHead>
              <TableHead>Last scan</TableHead>
              <TableHead>State</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {q.data.items.map((s) => (
              <TableRow key={s.id} data-testid="source-row">
                <TableCell>{s.name}</TableCell>
                <TableCell>{{ drive_folder: 'Drive folder', dump_folder: 'Dump folder', upload: 'Uploads' }[s.kind] ?? s.kind}</TableCell>
                <TableCell numeric>{s.files}</TableCell>
                <TableCell numeric>{s.photos}</TableCell>
                <TableCell>{s.level === 'index' ? 'Index' : 'Files'}</TableCell>
                <TableCell>{s.last_scan_at ? `${age(s.last_scan_at)} ago` : 'Never'}</TableCell>
                <TableCell>
                  <Badge size="xs" tone={s.state === 'error' ? 'err' : s.state === 'paused' ? 'neutral' : 'ok'}>
                    {s.state}
                  </Badge>
                  {s.error ? <span className="block text-faint text-g-err">{s.error}</span> : null}
                </TableCell>
                <TableCell className="text-end">
                  {s.kind !== 'upload' ? (
                    <Button size="icon-sm" variant="ghost" aria-label={`Scan ${s.name}`} onClick={() => void act(() => scanSource(s.id), 'Scanning')}>
                      <RefreshCw />
                    </Button>
                  ) : null}
                  {admin && s.kind !== 'upload' ? <RemoveSource source={s} onRemove={() => act(() => removeSource(s.id), 'Removing')} /> : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <Muted>No sources yet. Add a Drive folder or upload files.</Muted>
      )}
      {adding ? <AddFolderDialog onClose={() => setAdding(false)} /> : null}
    </div>
  );
}

function RemoveSource({ source, onRemove }: { source: Source; onRemove: () => Promise<unknown> }) {
  return (
    <AlertDialog tone="danger">
      <AlertDialogTrigger render={<Button size="icon-sm" variant="ghost" aria-label={`Remove ${source.name}`} />}>
        <Trash2 />
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {source.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Removes {source.files.toLocaleString('en-US')} clips and their index from Studio. Drive files are not touched.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction onAction={() => void onRemove()}>Remove</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AddFolderDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState('');
  const [folder, setFolder] = React.useState('');
  const [kind, setKind] = React.useState<'drive_folder' | 'dump_folder'>('drive_folder');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const save = async () => {
    if (!/^[\w-]{10,80}$/.test(folder.trim())) return setError('Paste the folder id from its Drive link.');
    setBusy(true);
    try {
      await addSource({ kind, name: name.trim() || 'Drive folder', drive_folder_id: folder.trim() });
      void qc.invalidateQueries({ queryKey: studioKeys.all });
      onClose();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent data-testid="add-folder-dialog">
        <DialogHeader>
          <DialogTitle>Add Drive folder</DialogTitle>
          <DialogDescription>Studio scans it every 10 minutes. Drive files are never moved.</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <Field>
            <FieldLabel>Name</FieldLabel>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-label="Folder name" />
          </Field>
          <Field>
            <FieldLabel>Folder id</FieldLabel>
            <Input value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Drive folder id" />
          </Field>
          <RadioGroup value={kind} onValueChange={(v) => setKind(v as typeof kind)} aria-label="Kind">
            <RadioGroupItem value="drive_folder">Footage folder</RadioGroupItem>
            <RadioGroupItem value="dump_folder" description="New files wait here until you organize them into shoots.">
              Set as dump folder
            </RadioGroupItem>
          </RadioGroup>
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} onClick={() => void save()}>
            Add folder
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- dump ----

function DumpTab() {
  const qc = useQueryClient();
  const sources = useQuery(sourcesQuery);
  const dumps = (sources.data?.items ?? []).filter((s) => s.kind === 'dump_folder' || s.kind === 'upload');
  const [sourceId, setSourceId] = React.useState<string>('');
  const sid = sourceId || dumps[0]?.id || '';
  const dump = useQuery({ ...dumpQuery(sid), enabled: !!sid });
  const shoots = useQuery(shootsQuery('all'));
  const [plan, setPlan] = React.useState<DumpPlan | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [picked, setPicked] = React.useState<string[]>([]);
  const [target, setTarget] = React.useState('');
  const [now] = React.useState(() => Date.now());
  const organize = async () => {
    setError(null);
    try {
      setPlan(await makePlan(sid));
    } catch (e) {
      setError(messageOf(e));
    }
  };
  const assign = async () => {
    try {
      const out = await assignClips(target, picked);
      toast({ title: `Moved ${out.moved} ${out.moved === 1 ? 'file' : 'files'} into ${out.shoot.title}`, tone: 'ok' });
      setPicked([]);
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  if (sources.isPending) return <Skeleton lines={3} />;
  if (!dumps.length) return <Muted data-testid="no-dump">No dump folder yet. Set one in Sources.</Muted>;
  const applied = (dump.data?.plans ?? []).filter((p) => p.status === 'applied' && p.undo_until && Date.parse(p.undo_until) > now);
  const waitingFiles = (dump.data?.files ?? []).filter((f) => f.dump_state === 'waiting' || f.dump_state === 'planned');
  return (
    <div className="flex flex-col gap-4" data-testid="dump-tab">
      {dumps.length > 1 ? (
        <Select value={sid} onValueChange={(v) => setSourceId(String(v))} items={dumps.map((d) => ({ value: d.id, label: d.name }))}>
          <SelectTrigger size="sm" aria-label="Dump source">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {dumps.map((d) => (
              <SelectItem key={d.id} value={d.id}>
                {d.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {dump.data ? (
        <Alert data-testid="dump-banner">
          <AlertTitle>
            {dump.data.waiting} files waiting · {dump.data.stable} stable
          </AlertTitle>
          <AlertAction>
            <Button size="sm" variant="primary" onClick={() => void organize()} data-testid="organize">
              Organize
            </Button>
          </AlertAction>
        </Alert>
      ) : dump.error ? (
        <StudioErrorLine error={dump.error} />
      ) : (
        <Skeleton lines={2} />
      )}
      {error ? (
        <ErrorLine live data-testid="dump-error">
          {error}
        </ErrorLine>
      ) : null}
      {applied.map((p) => (
        <UndoPlan key={p.id} plan={p} />
      ))}
      {waitingFiles.length ? (
        <Card padding="sm" className="flex flex-col gap-2">
          <span className="text-cap text-g-muted">Assign files to a shoot</span>
          {waitingFiles.map((f) => (
            <Checkbox key={f.id} checked={picked.includes(f.id)} onCheckedChange={(c) => setPicked((l) => (c ? [...l, f.id] : l.filter((x) => x !== f.id)))} data-testid="dump-file">
              {f.filename}
            </Checkbox>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <Select value={target} onValueChange={(v) => setTarget(String(v))} items={(shoots.data?.items ?? []).map((x) => ({ value: x.id, label: x.title }))}>
              <SelectTrigger size="sm" aria-label="Shoot to assign to">
                <SelectValue placeholder="Pick a shoot" />
              </SelectTrigger>
              <SelectContent>
                {(shoots.data?.items ?? []).map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" disabled={!picked.length || !target} onClick={() => void assign()} data-testid="assign">
              Assign {picked.length || ''}
            </Button>
          </div>
        </Card>
      ) : null}
      {plan ? <PlanDialog plan={plan} onPlan={setPlan} onClose={() => setPlan(null)} /> : null}
    </div>
  );
}

function UndoPlan({ plan }: { plan: DumpPlan }) {
  const qc = useQueryClient();
  return (
    <Alert data-testid="plan-undo">
      <AlertDescription>
        Organized {plan.body.groups.filter((g) => !g.ignored).length} shoots. Undo until {plan.undo_until?.slice(11, 16)}.
      </AlertDescription>
      <AlertAction>
        <AlertDialog>
          <AlertDialogTrigger render={<Button size="sm" variant="outline" />}>Undo</AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Undo the organize?</AlertDialogTitle>
              <AlertDialogDescription>The shoots it made go away and their files go back to the dump.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep them</AlertDialogCancel>
              <AlertDialogAction
                onAction={() =>
                  undoPlan(plan.id).then(
                    () => (toast({ title: 'Organize undone', tone: 'ok' }), qc.invalidateQueries({ queryKey: studioKeys.all })),
                    (e) => toast({ title: messageOf(e), tone: 'err' }),
                  )
                }
              >
                Undo
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </AlertAction>
    </Alert>
  );
}

function PlanDialog({ plan, onPlan, onClose }: { plan: DumpPlan; onPlan: (p: DumpPlan) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const edit = async (body: Parameters<typeof editPlan>[1]) => {
    try {
      onPlan(await editPlan(plan.id, body));
    } catch (e) {
      setError(messageOf(e));
    }
  };
  const apply = async () => {
    setBusy(true);
    try {
      await applyPlan(plan.id);
      toast({ title: 'Organized', tone: 'ok' });
      void qc.invalidateQueries({ queryKey: studioKeys.all });
      onClose();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent size="lg" data-testid="plan-dialog">
        <DialogHeader>
          <DialogTitle>Organize the dump</DialogTitle>
          <DialogDescription>One shoot per group. Drive files are never moved; only Studio's records change.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Accordion>
            {plan.body.groups.map((g) => (
              <AccordionItem key={g.key} value={g.key} data-testid="plan-group">
                <AccordionTrigger>
                  {g.label} · {g.camera} · {g.clip_ids.length} clips{g.ignored ? ' · ignored' : ''}
                </AccordionTrigger>
                <AccordionContent className="flex flex-col gap-3">
                  <Muted>
                    {g.days.join(', ')} · {(g.size_bytes / 1024 ** 3).toFixed(1)} GB · {g.summary}
                  </Muted>
                  <Field>
                    <FieldLabel>Shoot title</FieldLabel>
                    <Input defaultValue={g.target_title} onBlur={(e) => e.target.value !== g.target_title && void edit({ op: 'retarget', key: g.key, title: e.target.value })} aria-label={`Shoot title for ${g.label}`} />
                  </Field>
                  <div className="flex flex-wrap items-center gap-3">
                    <Switch checked={g.ignored} onCheckedChange={(c) => void edit({ op: 'ignore', key: g.key, ignored: c })}>
                      Ignore
                    </Switch>
                    <ButtonGroup>
                      <Button size="sm" onClick={() => void edit({ op: 'merge', key: g.key })}>
                        Merge
                      </Button>
                      <Button size="sm" onClick={() => void edit({ op: 'split', key: g.key })}>
                        Split
                      </Button>
                    </ButtonGroup>
                  </div>
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} onClick={() => void apply()} data-testid="plan-apply">
            Organize
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- ingest ----

function IngestTab() {
  const q = useQuery(footageStatusQuery);
  if (q.isPending) return <Skeleton lines={4} />;
  if (q.error) return <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const src = 'Studio footage index';
  return (
    <div className="flex flex-col gap-4" data-testid="ingest-tab">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Files" value={s.clips} source={src} variant="card" />
        <Stat label="Photos" value={s.photos} source={src} variant="card" />
        <Stat label="Indexed" value={s.indexed_pct != null ? Math.round(s.indexed_pct) : null} unit="%" source={src} variant="card" />
        <Stat label="Shots" value={s.shots} source={src} variant="card" />
        <Stat label="Tagged" value={s.tagged} source={src} variant="card" />
        <Stat label="Transcribed" value={s.transcribed} source={src} variant="card" />
        <Stat label="Size" value={(s.bytes / 1024 ** 3).toFixed(1)} unit="GB" source={src} variant="card" />
        <Stat label="Jobs waiting" value={s.jobs_waiting} source={src} variant="card" />
      </div>
      <div className="flex flex-col gap-3">
        {s.by_source.map((b) => (
          <div key={b.source_id} className="flex flex-col gap-1" data-testid="source-level">
            <span className="flex items-center gap-2 text-cap text-g-ink">
              {b.name}
              <Badge size="xs" variant="outline">
                {b.level === 'index' ? 'Index' : 'Files'}
              </Badge>
            </span>
            <Bar label={`${b.name} indexed`} value={b.clips ? Math.round((b.indexed / b.clips) * 100) : null} valueLabel={`${b.indexed} of ${b.clips}`} />
          </div>
        ))}
      </div>
      {s.errors.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>File</TableHead>
              <TableHead>Error</TableHead>
              <TableHead>When</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {s.errors.map((e) => (
              <TableRow key={`${e.clip_id}-${e.at}`}>
                <TableCell>{e.filename}</TableCell>
                <TableCell className="text-g-err">{e.error}</TableCell>
                <TableCell>{age(e.at)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <Link to="/studio/footage" search={{ tab: 'sources' } as never} className="text-cap">
        Sources
      </Link>
    </div>
  );
}
