import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { MessageSquare, Pencil, Trash2 } from 'lucide-react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Chip } from '@/components/ui/chip';
import { DatePicker } from '@/components/ui/date-picker';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Kbd } from '@/components/ui/kbd';
import { NumberField } from '@/components/ui/number-field';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Muted } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import {
  StudioError,
  deleteNote,
  doAction,
  editQuery,
  handoff,
  markSeen,
  patchEdit,
  patchNote,
  patchPost,
  rerender,
  studioKeys,
  timelineQuery,
  unapproveEdit,
  undoAction,
  type EditDetail,
  type Note,
} from './api';
import { MarkPostedDialog, RevisionDialog } from './dialogs';
import { LIMITS } from './forms';
import { useSheet } from './nav';
import { NOTE_STATUS, clock, displayStage, isOpenNote, sortNotes } from './model';
import { StudioPlayer, isTyping } from './player';
import { MemberPublishDialog, PostDialog, PostRunBar } from './post';
import { StudioErrorLine, atLeast, messageOf, useConfirmGate, useStudioRole } from './states';

const UNDO_MS = 10 * 60 * 1000;

/**
 * Watch, the edit page (§3.11): the player with note dots, versions, notes
 * saved at once with Undo, the request bar, the actions, Chats about this
 * and the timeline. A narrow window puts the video on top and the notes
 * below, the composer under the video.
 */
export function WatchScreen({ id, version, at, onVersion }: { id: string; version?: number; at?: number; onVersion: (v: number) => void }) {
  const q = useQuery(editQuery(id));
  if (q.isPending) return <Skeleton lines={6} data-testid="watch-loading" />;
  if (q.error) {
    if (q.error instanceof StudioError && (q.error.status === 404 || q.error.status === 403)) {
      return (
        <Empty data-testid="not-found">
          <EmptyHeader>
            <EmptyTitle>Page not found</EmptyTitle>
            <EmptyDescription>There is no video at this address.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      );
    }
    return <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />;
  }
  return <Watch detail={q.data} version={version} at={at} onVersion={onVersion} />;
}

function Watch({ detail, version, at, onVersion }: { detail: EditDetail; version?: number; at?: number; onVersion: (v: number) => void }) {
  const qc = useQueryClient();
  const { role, userId } = useStudioRole();
  const e = detail.edit;
  const versions = [...detail.versions].sort((a, b) => a.number - b.number);
  const latest = versions[versions.length - 1] ?? null;
  const v = versions.find((x) => x.number === version) ?? latest;
  const notes = sortNotes(detail.notes.filter((n) => v && n.version === v.number));
  const openCount = notes.filter((n) => n.status === 'open').length;
  const composer = React.useRef<HTMLTextAreaElement>(null);
  const [t, setT] = React.useState(at ?? 0);
  const [seekTo, setSeekTo] = React.useState<{ at: number; nonce: number } | null>(at != null ? { at, nonce: 1 } : null);
  const [text, setText] = React.useState('');
  const [general, setGeneral] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [approveError, setApproveError] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<'revise' | 'post' | 'posted' | 'publish' | null>(null);
  const [startedRun, setPostRunId] = React.useState<string | null>(null);
  const postRunId = startedRun ?? detail.post_run?.id ?? null;
  const posted = e.stage === 'posted';
  const manager = atLeast(role, 'manager');
  const gate = useConfirmGate();
  const sheet = useSheet();

  // A new version opens by itself when the composer is empty, else a toast offers it (§3.11).
  const seen = React.useRef(latest?.number ?? 0);
  React.useEffect(() => {
    if (!latest || latest.number <= seen.current) return;
    seen.current = latest.number;
    if (!text.trim()) onVersion(latest.number);
    else toast({ title: `v${latest.number} is ready`, tone: 'accent', action: { label: 'Open', onClick: () => onVersion(latest.number) } });
  }, [latest, onVersion, text]);

  React.useEffect(() => {
    if (v && !v.seen_at) void markSeen(e.id, v.number).catch(() => undefined);
  }, [e.id, v]);

  React.useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      // Enter outside a field goes to the composer; Space and the arrows are the player's (keyboard="global").
      if (ev.key === 'Enter' && !isTyping(ev.target) && !(ev.target instanceof HTMLButtonElement)) {
        ev.preventDefault();
        composer.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useScreenContext({
    title: e.name,
    selectedIds: [`edit:${e.id}`],
    summary: `${e.name}, v${v?.number ?? 'none'}, ${displayStage(e).label}, playhead ${clock(t)} (${Math.round(t)} ms), ${openCount} open notes. Last notes: ${notes
      .slice(-5)
      .map((n) => `${n.at_ms != null ? clock(n.at_ms) : 'general'} ${n.body}`)
      .join('; ')}`,
    quickActions: [{ label: 'Talk about this', prompt: `Talk about ${e.name}` }],
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: studioKeys.all });
  const saveNote = async () => {
    const body = text.trim();
    if (!body || !v || busy) return;
    setBusy(true);
    try {
      const out = await doAction({ tool: 'studio_add_note', args: { edit: e.id, version: v.number, at_ms: general ? null : Math.round(t), body }, via: 'watch' });
      setText('');
      const actionId = out.action?.id;
      toast({
        title: 'Note saved',
        tone: 'ok',
        duration: UNDO_MS,
        ...(actionId
          ? {
              action: {
                label: 'Undo',
                onClick: () =>
                  void undoAction(actionId).then(
                    () => (toast({ title: 'Note removed', tone: 'neutral' }), refresh()),
                    (err) => toast({ title: messageOf(err), tone: 'err' }),
                  ),
              },
            }
          : {}),
      });
    } catch (err) {
      toast({ title: messageOf(err), tone: 'err' });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const approve = async () => {
    if (!v) return;
    setApproveError(null);
    try {
      await doAction({ tool: 'studio_approve', args: { edit: e.id, version: v.number }, via: 'watch' });
      toast({ title: `${e.name} approved`, tone: 'ok' });
    } catch (err) {
      setApproveError(messageOf(err));
    } finally {
      refresh();
    }
  };
  const simple = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast({ title: done, tone: 'ok' });
    } catch (err) {
      toast({ title: messageOf(err), tone: 'err' });
    } finally {
      refresh();
    }
  };

  const ratio = e.format === 'short-form' ? 9 / 16 : 16 / 9;
  const stage = displayStage(e);
  return (
    <div className="flex flex-col gap-4" data-testid="watch" data-edit={e.id} data-stage={e.stage}>
      <div className="flex flex-wrap items-center gap-2" data-layout="studio-watch.header" data-region="studio.watch.header">
        <RenameTitle id={e.id} name={e.name} locked={e.name_state === 'final'} canRename={manager || e.owner_user_id === userId} />
        <Badge tone={stage.tone} data-testid="stage-chip">
          {stage.label}
        </Badge>
        {versions.length ? (
          <Select value={String(v?.number ?? '')} onValueChange={(x) => onVersion(Number(x))} items={versions.map((x) => ({ value: String(x.number), label: `v${x.number} · ${x.created_at.slice(0, 10)}${!x.seen_at ? ' · New' : ''}` }))}>
            <SelectTrigger size="sm" aria-label="Version" data-testid="version-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[...versions].reverse().map((x) => (
                <SelectItem key={x.number} value={String(x.number)}>
                  v{x.number} · {x.created_at.slice(0, 10)}
                  {!x.seen_at ? ' · New' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        <Button size="sm" variant="ghost" className="ms-auto" render={<Link to="/studio" search={{ about: `edit:${e.id}` }} />}>
          <MessageSquare /> Talk about this
        </Button>
      </div>

      {/* GladOS's watch page: the player and the notes at 1.6 : 1, 24 apart. */}
      <div className="grid gap-6 md:grid-cols-[minmax(0,1.6fr)_minmax(300px,1fr)]">
        <div className="flex min-w-0 flex-col gap-3" data-layout="studio-watch.player" data-region="studio.watch.player">
          {v ? (
            <StudioPlayer
              src={v.video_url}
              poster={v.poster_url}
              ratio={ratio}
              notes={notes}
              keyboard="global"
              seekTo={seekTo}
              onTime={setT}
              label={`${e.name} v${v.number}`}
              className={ratio < 1 ? 'mx-auto w-full max-w-sm' : undefined}
            />
          ) : (
            <Card padding="md" data-testid="no-version">
              <p className="m-0 text-[14px] text-g-ink">Studio is still cutting this. Progress shows in Queue.</p>
              <Progress value={e.progress != null ? Math.round(e.progress * 100) : null} live size="sm" aria-label="Cutting progress" className="mt-3" />
              <Button size="sm" variant="ghost" className="mt-2" render={<Link to="/studio/queue" />}>
                Open Queue
              </Button>
            </Card>
          )}
          {v ? (
            <div className="flex flex-col gap-2" data-testid="watch-composer">
              {posted ? (
                <Muted data-testid="posted-no-revisions">A posted video takes no more revisions.</Muted>
              ) : (
                <>
                  <Textarea
                    ref={composer}
                    value={text}
                    onChange={(x) => setText(x.target.value)}
                    maxLength={LIMITS.note}
                    autosize
                    placeholder={general ? 'Type a note for the whole video. Enter saves it.' : `Type a note at ${clock(t)}. Enter saves it.`}
                    aria-label={general ? 'Note for the whole video' : `Note at ${clock(t)}`}
                    disabled={busy}
                    onKeyDown={(x) => {
                      if (x.key === 'Enter' && !x.shiftKey) {
                        x.preventDefault();
                        void saveNote();
                      }
                    }}
                    data-testid="note-input"
                  />
                  <div className="flex flex-wrap items-center gap-3">
                    <Checkbox checked={general} onCheckedChange={(c) => setGeneral(!!c)}>
                      Whole video
                    </Checkbox>
                    <Muted className="flex items-center gap-1">
                      <Kbd>Space</Kbd> plays · <Kbd>←</Kbd>
                      <Kbd>→</Kbd> 5 s · <Kbd>Enter</Kbd> saves
                    </Muted>
                  </div>
                </>
              )}
            </div>
          ) : null}
          {v && !posted ? (
            <Card padding="sm" className="flex flex-wrap items-center gap-2" data-testid="request-bar">
              {/* W03-17: in a narrow watch column the label shortens with an ellipsis instead of leaving the bar */}
              <Button variant="outline" size="sm" className="min-w-0 max-w-full shrink" onClick={() => setDialog('revise')} data-testid="request-revision">
                <span className="min-w-0 truncate">
                  Request revision ({openCount} open {openCount === 1 ? 'note' : 'notes'})
                </span>
              </Button>
              {e.stage === 'review' && manager ? (
                <Button variant="primary" size="sm" onClick={() => void approve()} data-testid="watch-approve">
                  Approve
                </Button>
              ) : null}
              {e.stage === 'review' && !manager ? (
                <Button variant="primary" size="sm" onClick={() => void simple(() => handoff(e.id, { action: 'send_for_approval' }), 'Sent for approval')}>
                  Send for approval
                </Button>
              ) : null}
              {e.stage === 'approved' && manager ? (
                <>
                  <Button size="sm" variant="primary" onClick={() => setDialog('post')} data-testid="watch-post">
                    Post
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setDialog('posted')}>
                    Mark posted
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void simple(() => unapproveEdit(e.id), 'Unapproved')}>
                    Unapprove
                  </Button>
                </>
              ) : null}
              {e.stage === 'approved' && !manager && e.handoff === 'team' ? (
                <Button size="sm" variant="primary" onClick={() => setDialog('publish')}>
                  Publish
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void gate
                    .run((confirm) => rerender(e.id, { confirm }), 'Re-render')
                    .then(
                      (out) => (out ? (toast({ title: 'Re-render queued', tone: 'ok' }), refresh()) : undefined),
                      (err) => toast({ title: messageOf(err), tone: 'err' }),
                    )
                }
              >
                Re-render
              </Button>
              {manager ? (
                <Button size="sm" variant="ghost" onClick={() => void simple(() => patchEdit(e.id, { set_aside: !e.set_aside }), e.set_aside ? 'Back in the brief' : 'Set aside')}>
                  {e.set_aside ? 'Bring back' : 'Set aside'}
                </Button>
              ) : null}
            </Card>
          ) : null}
          {approveError ? (
            <Alert tone="err" data-testid="approve-refused">
              <AlertTitle>Approve was refused</AlertTitle>
              <AlertDescription>{approveError}</AlertDescription>
            </Alert>
          ) : null}
          {postRunId ? <PostRunBar id={postRunId} /> : null}
        </div>

        <div className="flex min-w-0 flex-col gap-4" data-layout="studio-watch.notes" data-region="studio.watch.notes">
          <Card padding="sm">
            <CardHeader>
              <CardTitle>Notes</CardTitle>
            </CardHeader>
            <CardContent className="pt-2">
              {notes.length ? (
                <ScrollArea className="max-h-[420px]">
                  <ItemGroup divided data-testid="watch-notes">
                    {notes.map((n) => (
                      <NoteRow key={n.id} note={n} manager={manager} mine={n.author_user_id === userId} onSeek={(ms) => setSeekTo({ at: ms, nonce: Date.now() })} onChanged={refresh} />
                    ))}
                  </ItemGroup>
                </ScrollArea>
              ) : (
                <Muted data-testid="no-notes">No notes on this version yet.</Muted>
              )}
            </CardContent>
          </Card>
          <Details detail={detail} manager={manager} onSheet={(s) => sheet('threads', { about: s })} />
          <TimelineCard id={e.id} />
        </div>
      </div>

      {dialog === 'revise' && v ? <RevisionDialog open onOpenChange={(o) => (!o ? setDialog(null) : undefined)} editId={e.id} version={v.number} openNotes={openCount} via="watch" styleId={e.style_id} /> : null}
      {dialog === 'posted' ? <MarkPostedDialog open onOpenChange={(o) => (!o ? setDialog(null) : undefined)} editId={e.id} via="watch" /> : null}
      {dialog === 'post' ? <PostDialog open onOpenChange={(o) => (!o ? setDialog(null) : undefined)} editId={e.id} editName={e.name} onRun={(r) => setPostRunId(r.id)} /> : null}
      {dialog === 'publish' ? <MemberPublishDialog open onOpenChange={(o) => (!o ? setDialog(null) : undefined)} editId={e.id} /> : null}
      {gate.dialog}
    </div>
  );
}

function RenameTitle({ id, name, locked, canRename }: { id: string; name: string; locked: boolean; canRename: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = React.useState(false);
  const [value, setValue] = React.useState(name);
  const save = async () => {
    setEditing(false);
    if (!value.trim() || value.trim() === name) return;
    try {
      await patchEdit(id, { name: value.trim() });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  if (editing)
    return (
      <Input autoFocus value={value} onChange={(e) => setValue(e.target.value)} onBlur={() => void save()} onKeyDown={(e) => e.key === 'Enter' && void save()} maxLength={80} aria-label="Video name" className="max-w-sm" />
    );
  return (
    <span className="flex items-center gap-1">
      <h2 className="m-0 text-section font-light text-g-ink" data-testid="watch-title">
        {name}
      </h2>
      {canRename && !locked ? (
        <Button size="icon-sm" variant="ghost" aria-label="Rename" onClick={() => (setValue(name), setEditing(true))}>
          <Pencil />
        </Button>
      ) : null}
    </span>
  );
}

function NoteRow({ note: n, manager, mine, onSeek, onChanged }: { note: Note; manager: boolean; mine: boolean; onSeek: (ms: number) => void; onChanged: () => void }) {
  const [editing, setEditing] = React.useState(false);
  const [body, setBody] = React.useState(n.body);
  const st = NOTE_STATUS[n.status] ?? { label: n.status, tone: 'neutral' as const };
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      onChanged();
    }
  };
  const badge = (
    <Badge size="xs" tone={st.tone} data-testid="note-status">
      {st.label}
    </Badge>
  );
  return (
    <Item size="sm" data-testid="note-row" data-status={n.status} data-at={n.at_ms ?? 'general'}>
      <ItemContent>
        <ItemTitle className="flex flex-wrap items-center gap-2">
          {n.at_ms != null ? (
            <Chip size="compact" pressed={false} onPressedChange={() => onSeek(n.at_ms!)} data-testid="note-time">
              {clock(n.at_ms)}
            </Chip>
          ) : (
            <Badge size="xs" variant="outline">
              Whole video
            </Badge>
          )}
          {editing ? (
            <Input
              autoFocus
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={LIMITS.note}
              aria-label="Note"
              onKeyDown={(e) => {
                if (e.key === 'Enter') void run(() => patchNote(n.id, { body: body.trim() })).then(() => setEditing(false));
                if (e.key === 'Escape') setEditing(false);
              }}
            />
          ) : (
            <span>{n.body}</span>
          )}
        </ItemTitle>
        <ItemDescription className="flex flex-wrap items-center gap-2">
          {n.status === 'cant_do' && n.reason ? (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>{badge}</TooltipTrigger>
              <TooltipContent>{n.reason}</TooltipContent>
            </Tooltip>
          ) : (
            badge
          )}
          {n.author_kind === 'agent' ? <span>by Studio</span> : null}
          {n.lesson ? <span>Lesson: {n.lesson}</span> : null}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {n.status === 'open' && (mine || manager) ? (
          <>
            <Button size="icon-sm" variant="ghost" aria-label="Edit the note" onClick={() => setEditing(true)}>
              <Pencil />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Delete the note" onClick={() => void run(() => deleteNote(n.id))}>
              <Trash2 />
            </Button>
          </>
        ) : null}
        {manager && (n.status === 'open' || n.status === 'fixed' || n.status === 'cant_do') ? (
          <Button size="sm" variant="ghost" onClick={() => void run(() => doAction({ tool: 'studio_resolve_note', args: { id: n.id }, via: 'watch' }))}>
            Resolve
          </Button>
        ) : null}
        {manager && (n.status === 'resolved' || n.status === 'fixed') ? (
          <Button size="sm" variant="ghost" onClick={() => void run(() => doAction({ tool: 'studio_reopen_note', args: { id: n.id }, via: 'watch' }))}>
            Reopen
          </Button>
        ) : null}
        {manager && isOpenNote(n.status) && n.status === 'open' ? (
          <Select value={n.scope ?? 'edit'} onValueChange={(s) => void run(() => patchNote(n.id, { scope: String(s) }))} items={[{ value: 'edit', label: 'This edit' }, { value: 'style', label: 'The style' }, { value: 'universal', label: 'Universal' }]}>
            <SelectTrigger size="sm" aria-label="Lesson scope">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="edit">This edit</SelectItem>
              <SelectItem value="style">The style</SelectItem>
              <SelectItem value="universal">Universal</SelectItem>
            </SelectContent>
          </Select>
        ) : null}
      </ItemActions>
    </Item>
  );
}

/** Due date, posts with their views, and Chats about this (§3.11). */
function Details({ detail, manager, onSheet }: { detail: EditDetail; manager: boolean; onSheet: (about: string) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const e = detail.edit;
  const due = e.due_on ? new Date(`${e.due_on}T00:00:00`) : undefined;
  const save = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      toast({ title: messageOf(err), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  return (
    <Card padding="sm" className="flex flex-col gap-3">
      {manager ? (
        <div className="flex items-center gap-2">
          <Muted>Due</Muted>
          <DatePicker
            value={due}
            onValueChange={(d) => void save(() => patchEdit(e.id, { due_on: d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : null }))}
            aria-label="Due date"
            placeholder="No due date"
          />
        </div>
      ) : null}
      {detail.posts.length ? (
        <ItemGroup data-testid="watch-posts">
          {detail.posts.map((p) => (
            <Item key={p.id} size="sm">
              <ItemContent>
                <ItemTitle>
                  {p.platform} · {p.account} · {p.posted_on}
                </ItemTitle>
                {p.url ? (
                  <ItemDescription>
                    <a href={p.url}>{p.url}</a>
                  </ItemDescription>
                ) : null}
              </ItemContent>
              {manager ? (
                <ItemActions>
                  <NumberField size="sm" min={0} value={p.views ?? null} onValueChange={(n) => (n != null ? void save(() => patchPost(p.id, { views: n })) : undefined)} aria-label={`Views on ${p.platform}`} />
                </ItemActions>
              ) : null}
            </Item>
          ))}
        </ItemGroup>
      ) : null}
      <div className="flex flex-col gap-1" data-testid="chats-about">
        <span className="text-cap uppercase tracking-wider text-g-muted">Chats about this</span>
        {detail.chats.length ? (
          <ItemGroup>
            {detail.chats.slice(0, 10).map((c) => (
              <Item key={c.thread_id} size="sm" onClick={() => void navigate({ to: '/studio/t/$threadId', params: { threadId: c.thread_id } })}>
                <ItemContent>
                  <ItemTitle>{c.title || 'Studio chat'}</ItemTitle>
                  <ItemDescription>{c.as_subject ? 'Subject' : 'Mentioned'}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        ) : (
          <Muted>No chats about this yet.</Muted>
        )}
        {manager ? (
          <Button size="sm" variant="ghost" className="self-start" onClick={() => onSheet(`edit:${e.id}`)}>
            All
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

function TimelineCard({ id }: { id: string }) {
  const [open, setOpen] = React.useState<string[]>([]);
  const q = useQuery({ ...timelineQuery(id), enabled: open.includes('timeline') });
  return (
    <Accordion value={open} onValueChange={(v) => setOpen(v as string[])}>
      <AccordionItem value="timeline">
        <AccordionTrigger>Timeline</AccordionTrigger>
        <AccordionContent>
          {q.isPending ? (
            <Skeleton lines={3} />
          ) : q.error ? (
            <StudioErrorLine error={q.error} />
          ) : q.data.events.length ? (
            <ItemGroup>
              {q.data.events.map((ev, i) => (
                <Item key={i} size="sm">
                  <ItemContent>
                    <ItemTitle>{ev.summary}</ItemTitle>
                    <ItemDescription>
                      {ev.kind} · {ev.at.slice(0, 16).replace('T', ' ')}
                    </ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          ) : (
            <Muted>Nothing yet.</Muted>
          )}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
