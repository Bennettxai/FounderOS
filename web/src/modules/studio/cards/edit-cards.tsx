import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Check, Copy, Download, ExternalLink, MessageSquareMore, Pin, Play, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { doAction, studioKeys, type Edit, type EditHit, type Note, type Post, type Version } from '../api';
import { NOTE_STATUS, clock, duration, sortNotes } from '../model';
import { StudioPlayer } from '../player';
import { messageOf } from '../states';
import { GoneBadge, Poster, StageChip, asArray, asRef, str, useCardHost, useCardMessage, useCardRef, type CardJson } from './shared';

/** A card button press is Brody's own action: it runs directly with a receipt (§3.10, §7.3). */
export function useCardAction() {
  const qc = useQueryClient();
  const host = useCardHost();
  return React.useCallback(
    async (tool: string, args: Record<string, unknown>, done: string) => {
      try {
        await doAction({ tool, args, via: 'card', thread_id: host.threadId });
        toast({ title: done, tone: 'ok' });
      } catch (e) {
        toast({ title: messageOf(e), tone: 'err' });
      } finally {
        void qc.invalidateQueries({ queryKey: studioKeys.all });
      }
    },
    [host.threadId, qc],
  );
}

function ratioOf(format: string | null | undefined) {
  return format === 'short-form' ? 9 / 16 : 16 / 9;
}

// ---- edit ----

/** `play` cards already docked in this session, by message: a card remounting (scroll, refetch) never docks twice. */
const docked = new Set<string>();

export function EditCard({ card }: { card: CardJson }) {
  const ref = asRef(card.ref);
  const { data, gone } = useCardRef<Edit>(ref, card.snapshot as Edit | null);
  const host = useCardHost();
  const msg = useCardMessage();
  const act = useCardAction();
  const posts = asArray<Post>(card.posts);
  const versions = asArray<Version>(card.versions);
  // "play v3" (studio_get_edit with play): the card names the version and docks it once, when it arrives live.
  const asked = card.play === true && ref?.kind === 'edit' && typeof ref.version === 'number' ? ref.version : null;
  const dock = host.dock;
  React.useEffect(() => {
    if (asked == null || !ref || !msg?.live || !dock || gone) return;
    const key = `${msg.id}:${ref.id}`;
    if (docked.has(key)) return;
    docked.add(key);
    dock({ edit_id: ref.id, version: asked });
  }, [asked, dock, gone, msg, ref]);
  if (!data) return null;
  const e = data;
  const latest = e.latest_version ?? versions[versions.length - 1]?.number ?? null;
  const shown = asked ?? latest;
  const play = () => (shown != null ? host.dock?.({ edit_id: e.id, version: shown }) : undefined);
  return (
    <Card padding="sm" dimmed={gone} data-testid="edit-card" data-edit={e.id} className="flex max-w-xl gap-4">
      <Poster poster={e.poster_url} preview={gone ? null : e.preview_url} ratio={ratioOf(e.format)} label={e.name} className="w-20 flex-none self-start" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-[14px] font-medium text-g-ink">{e.name}</span>
          <StageChip edit={e} />
          {gone ? <GoneBadge /> : null}
        </div>
        <Muted className="flex flex-wrap gap-x-3 gap-y-0.5">
          <span>{e.format}</span>
          {duration(e.duration_s) ? <span>{duration(e.duration_s)}</span> : null}
          {latest != null ? <span>v{latest}</span> : <span>No version yet</span>}
          {e.open_notes ? <span>{e.open_notes} open {e.open_notes === 1 ? 'note' : 'notes'}</span> : null}
          {e.due_on ? <span>Due {e.due_on}</span> : null}
        </Muted>
        {posts.length ? (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-faint text-g-muted">
            {posts.map((p) => (
              <li key={p.id}>
                {p.platform} · {p.posted_on}
                {p.views != null ? ` · ${p.views.toLocaleString('en-US')} views` : ''}
              </li>
            ))}
          </ul>
        ) : null}
        {!gone ? (
          <div className="flex flex-wrap gap-1">
            {latest != null ? (
              host.dock ? (
                <Button size="sm" variant="ghost" onClick={play} data-testid="card-play">
                  <Play /> Play
                </Button>
              ) : (
                <Button size="sm" variant="ghost" render={<Link to="/studio/videos/$id" params={{ id: e.id }} search={{ v: latest }} />}>
                  <Play /> Play
                </Button>
              )
            ) : null}
            {e.stage === 'review' && latest != null ? (
              <Button size="sm" variant="ghost" onClick={() => void act('studio_approve', { edit: e.id, version: latest }, `${e.name} approved`)} data-testid="card-approve">
                <Check /> Approve
              </Button>
            ) : null}
            {e.stage !== 'posted' && latest != null && host.revise ? (
              <Button size="sm" variant="ghost" onClick={() => host.revise?.(e.id, latest)}>
                <RotateCcw /> Revise
              </Button>
            ) : null}
            {e.stage === 'approved' && host.markPosted ? (
              <Button size="sm" variant="ghost" onClick={() => host.markPosted?.(e.id)}>
                Mark posted
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" render={<Link to="/studio/videos/$id" params={{ id: e.id }} search={latest != null ? { v: latest } : {}} />}>
              <ExternalLink /> Open edit
            </Button>
            {host.pin && ref ? (
              <Button size="sm" variant="ghost" onClick={() => host.pin?.({ kind: 'edit', id: e.id })}>
                <Pin /> Pin as subject
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

// ---- edit_list ----

function HitCard({ hit }: { hit: EditHit }) {
  const host = useCardHost();
  return (
    <Card padding="sm" className="flex flex-col gap-2" data-testid="edit-hit" data-edit={hit.id} data-stage={hit.stage}>
      <Poster poster={hit.poster_url} preview={hit.preview_url} label={hit.name} />
      <div className="flex min-w-0 flex-col gap-1">
        <span className="truncate text-[13px] text-g-ink">{hit.name}</span>
        <span className="flex flex-wrap items-center gap-1">
          <StageChip edit={{ display_stage: hit.stage }} />
          {hit.version != null ? <Badge size="xs" variant="outline">v{hit.version}</Badge> : null}
        </span>
        {hit.why.length ? <span className="line-clamp-2 text-faint text-g-muted">{hit.why.join(' · ')}</span> : null}
      </div>
      <div className="flex gap-1">
        {hit.kind === 'edit' && hit.version != null && host.dock ? (
          <Button size="icon-sm" variant="ghost" aria-label={`Play ${hit.name}`} onClick={() => host.dock?.({ edit_id: hit.id, version: hit.version! })}>
            <Play />
          </Button>
        ) : null}
        {hit.kind === 'edit' ? (
          <Button size="icon-sm" variant="ghost" aria-label={`Open ${hit.name}`} render={<Link to="/studio/videos/$id" params={{ id: hit.id }} />}>
            <ExternalLink />
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

export function EditListCard({ card }: { card: CardJson }) {
  const items = asArray<EditHit>(card.items);
  const [shown, setShown] = React.useState(12);
  const filter = (card.filter && typeof card.filter === 'object' ? card.filter : {}) as Record<string, unknown>;
  const chips = Object.entries(filter).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length));
  return (
    <div className="flex flex-col gap-3" data-testid="edit-list-card">
      {chips.length ? (
        <div className="flex flex-wrap gap-1" aria-label="Filter">
          {chips.map(([k, v]) => (
            <Chip key={k} size="compact" pressed>
              {k}: {Array.isArray(v) ? v.join(', ') : String(v)}
            </Chip>
          ))}
        </div>
      ) : null}
      {items.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(3,238px)]" data-testid="edit-list-tiles">
          {items.slice(0, shown).map((h) => (
            <HitCard key={h.id} hit={h} />
          ))}
        </div>
      ) : (
        <Muted>No videos match.</Muted>
      )}
      {items.length > shown || card.more ? (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setShown((n) => n + 12)} disabled={items.length <= shown}>
          Show all
        </Button>
      ) : null}
    </div>
  );
}

// ---- compare ----

export function CompareCard({ card }: { card: CardJson }) {
  const cv = (card.compare ?? {}) as { a?: Version | null; b?: Version | null; resolved_between?: Note[] };
  const [swap, setSwap] = React.useState(false);
  const [side, setSide] = React.useState<'a' | 'b'>('a');
  const [sync, setSync] = React.useState<{ at: number; nonce: number } | null>(null);
  const a = swap ? cv.b : cv.a;
  const b = swap ? cv.a : cv.b;
  const host = useCardHost();
  if (!a || !b) return <Muted>One of those versions no longer exists.</Muted>;
  return (
    <Card padding="sm" className="flex flex-col gap-3" data-testid="compare-card">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup size="sm" value={[side]} onValueChange={(v) => v[0] && setSide(v[0] as 'a' | 'b')} aria-label="Which side plays">
          <ToggleGroupItem value="a">A · v{a.number}</ToggleGroupItem>
          <ToggleGroupItem value="b">B · v{b.number}</ToggleGroupItem>
        </ToggleGroup>
        <Button size="sm" variant="ghost" onClick={() => setSwap((s) => !s)}>
          Swap sides
        </Button>
        {host.pin ? (
          <Button size="sm" variant="ghost" onClick={() => host.pin?.({ kind: 'edit', id: (side === 'a' ? a : b).edit_id, version: (side === 'a' ? a : b).number })}>
            Pick version
          </Button>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {[a, b].map((v, i) => (
          <StudioPlayer key={`${v.number}-${i}`} src={v.video_url} poster={v.poster_url} seekTo={sync} label={`v${v.number}`} compact />
        ))}
      </div>
      <Button size="sm" variant="ghost" className="self-start" onClick={() => setSync({ at: 0, nonce: Date.now() })}>
        Back to the start on both
      </Button>
      {cv.resolved_between?.length ? (
        <ItemGroup>
          {cv.resolved_between.map((n) => (
            <Item key={n.id} size="sm">
              <ItemContent>
                <ItemTitle>
                  {n.at_ms != null ? clock(n.at_ms) : 'Whole video'} · {n.body}
                </ItemTitle>
                <ItemDescription>{NOTE_STATUS[n.status]?.label ?? n.status}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Muted>No notes resolved between them.</Muted>
      )}
    </Card>
  );
}

// ---- files ----

type FileRow = { clip_id: string; filename: string; path: string; duration_ms: number | null; size_bytes: number; url: string | null; shoot_id?: string | null };

function bytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

export function FilesCard({ card }: { card: CardJson }) {
  const versions = asArray<Version>(card.versions);
  const clips = asArray<FileRow>(card.clips);
  const host = useCardHost();
  const copy = (p: string) => {
    void navigator.clipboard?.writeText(p).then(
      () => toast({ title: 'Path copied', tone: 'ok' }),
      () => toast({ title: "The path couldn't be copied", tone: 'err' }),
    );
  };
  return (
    <Card padding="sm" data-testid="files-card" className="flex flex-col gap-2">
      {card.level === 'files' ? <Muted>Listed by shoot and date: this source isn't indexed.</Muted> : null}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>File</TableHead>
            <TableHead>Length</TableHead>
            <TableHead>Size</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {versions.flatMap((v) =>
            [
              { key: `v${v.number}-mp4`, name: `v${v.number}.mp4`, url: v.video_url, len: duration(v.duration_s) },
              v.poster_url ? { key: `v${v.number}-poster`, name: `v${v.number} poster`, url: v.poster_url, len: null } : null,
              v.preview_url ? { key: `v${v.number}-preview`, name: `v${v.number} preview`, url: v.preview_url, len: null } : null,
            ]
              .filter((x): x is { key: string; name: string; url: string | null; len: string | null } => !!x)
              .map((f) => (
                <TableRow key={f.key} data-testid="file-row">
                  <TableCell>{f.name}</TableCell>
                  <TableCell>{f.len ?? ''}</TableCell>
                  <TableCell />
                  <TableCell className="text-end">
                    {f.key.endsWith('mp4') && host.dock ? (
                      <Button size="icon-sm" variant="ghost" aria-label={`Play ${f.name}`} onClick={() => host.dock?.({ edit_id: v.edit_id, version: v.number })}>
                        <Play />
                      </Button>
                    ) : null}
                    {f.url ? (
                      <Button size="icon-sm" variant="ghost" aria-label={`Download ${f.name}`} render={<a href={f.url} download />}>
                        <Download />
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              )),
          )}
          {clips.map((c) => (
            <TableRow key={c.clip_id} data-testid="file-row">
              <TableCell>
                <span className="flex flex-col">
                  <span>{c.filename}</span>
                  <span className="text-faint text-g-muted">{c.path}</span>
                </span>
              </TableCell>
              <TableCell>{c.duration_ms != null ? clock(c.duration_ms) : ''}</TableCell>
              <TableCell>{bytes(c.size_bytes)}</TableCell>
              <TableCell className="text-end">
                {c.url ? (
                  <Button size="icon-sm" variant="ghost" aria-label={`Download ${c.filename}`} render={<a href={c.url} download />}>
                    <Download />
                  </Button>
                ) : null}
                <Button size="icon-sm" variant="ghost" aria-label={`Copy the path of ${c.filename}`} onClick={() => copy(c.path)}>
                  <Copy />
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {!versions.length && !clips.length ? <Muted>No files yet.</Muted> : null}
    </Card>
  );
}

// ---- notes ----

export function NotesCard({ card }: { card: CardJson }) {
  const notes = sortNotes(asArray<Note>(card.notes));
  const host = useCardHost();
  const act = useCardAction();
  const ref = asRef(card.ref);
  if (!notes.length) return <Muted>No notes on this version.</Muted>;
  const open = notes.filter((n) => n.status === 'open');
  const rest = notes.filter((n) => n.status !== 'open');
  return (
    <Card padding="sm" data-testid="notes-card">
      <ItemGroup divided>
        {[...open, ...rest].map((n) => (
          <Item key={n.id} size="sm" data-testid="note-row" data-status={n.status}>
            <ItemContent>
              <ItemTitle className="flex flex-wrap items-center gap-2">
                {n.at_ms != null ? (
                  <Chip size="compact" pressed={false} onPressedChange={() => (host.seek ? host.seek(n.at_ms!) : host.dock?.({ edit_id: n.edit_id, version: n.version, at_ms: n.at_ms }))} data-testid="ref-chip">
                    {clock(n.at_ms)}
                  </Chip>
                ) : (
                  <Badge size="xs" variant="outline">
                    Whole video
                  </Badge>
                )}
                <span>{n.body}</span>
              </ItemTitle>
              <ItemDescription>
                <Badge size="xs" tone={NOTE_STATUS[n.status]?.tone ?? 'neutral'}>
                  {NOTE_STATUS[n.status]?.label ?? n.status}
                </Badge>
                {n.reason ? ` ${n.reason}` : ''}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {n.status === 'open' || n.status === 'fixed' || n.status === 'cant_do' ? (
                <Button size="sm" variant="ghost" onClick={() => void act('studio_resolve_note', { id: n.id }, 'Note resolved')}>
                  Resolve
                </Button>
              ) : null}
              {n.status === 'resolved' || n.status === 'fixed' ? (
                <Button size="sm" variant="ghost" onClick={() => void act('studio_reopen_note', { id: n.id }, 'Note reopened')}>
                  Reopen
                </Button>
              ) : null}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
      {ref && str(ref.kind) === 'edit' ? (
        <Button size="sm" variant="ghost" render={<Link to="/studio/videos/$id" params={{ id: ref.id }} />}>
          <MessageSquareMore /> Open in Watch
        </Button>
      ) : null}
    </Card>
  );
}

