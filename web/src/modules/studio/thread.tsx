import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { EllipsisVertical, ExternalLink, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted } from '@/components/ui/typography';
import { AgentThread, useScreenContext, type ProseRefs } from '@/modules/agents/public';
import { doAction, editQuery, lastSeqQuery, markRead, patchThread, savePlayer, setSubject, studioKeys, threadPlayerQuery, threadsQuery, undoAction, type Ref } from './api';
import { BeginEditDialog } from './begin-edit';
import { CardHostContext, type CardHost } from './cards';
import { StudioCommands } from './commands';
import { MarkPostedDialog, RevisionDialog } from './dialogs';
import { useRefName } from './landing';
import { ChatLayout } from './chat-layout';
import { LIMITS } from './forms';
import { clock, displayStage, isOpenNote, refKey } from './model';
import { StudioPlayer, type PlayerHandle } from './player';
import { NotSetUp, StudioErrorLine, messageOf, useStudioStatus } from './states';

type Dock = { edit_id: string; version: number; at_ms?: number | null; anchor?: string | null };

/**
 * A Studio chat (§3.6): header, the pinned subject bar, M05's <AgentThread>
 * with Studio's cards, the player dock (a resizable right column at 1024 px
 * and up, under the subject below that, a mini player at 390 px) and Note
 * mode at the playhead.
 */
export function StudioThreadScreen({ threadId }: { threadId: string }) {
  const qc = useQueryClient();
  const threads = useQuery(threadsQuery());
  const archived = useQuery({ ...threadsQuery({ archived: true }), enabled: threads.isSuccess && !threads.data.items.some((t) => t.thread_id === threadId) });
  const row = threads.data?.items.find((t) => t.thread_id === threadId) ?? archived.data?.items.find((t) => t.thread_id === threadId);
  const status = useStudioStatus();
  const [dock, setDock] = React.useState<Dock | null>(null);
  const [attached, setAttached] = React.useState<{ ref: Ref; label: string }[]>([]);
  const [revise, setRevise] = React.useState<{ editId: string; version: number | null; via: 'card' | 'command' } | null>(null);
  const [posted, setPosted] = React.useState<string | null>(null);
  const [beginWith, setBeginWith] = React.useState(false);
  const [seekTo, setSeekTo] = React.useState<{ at: number; nonce: number } | null>(null);
  const lastCard = React.useRef<string | null>(null);
  const restore = useQuery({ ...threadPlayerQuery(threadId), enabled: !!row });
  const subject = row?.subject ?? null;
  const subjectInfo = useRefName(subject);
  // Only for a thread the list knows: an unknown id is Page not found, not a failed read.
  const lastSeq = useQuery({ ...lastSeqQuery(threadId), enabled: !!row });
  const [openedAt] = React.useState(() => Date.now());
  // The subject by value, so the card host changes only when the subject does (the thread list refetches often).
  const subjectKind = subject?.kind ?? null;
  const subjectId = subject?.id ?? null;
  const pinned = React.useMemo<Ref | null>(() => (subjectKind && subjectId ? { kind: subjectKind, id: subjectId } : null), [subjectKind, subjectId]);
  const root = React.useRef<HTMLDivElement>(null);
  const stopped = useEscStops(root);

  React.useEffect(() => {
    if (lastSeq.data) void markRead(threadId, lastSeq.data).then(() => qc.invalidateQueries({ queryKey: studioKeys.threads() }), () => undefined);
  }, [lastSeq.data, qc, threadId]);

  const pin = React.useCallback(
    async (ref: Ref | null, via: 'player' | 'mention' | 'pick' | 'clear') => {
      try {
        await setSubject(threadId, ref, via);
      } catch (e) {
        toast({ title: messageOf(e), tone: 'err' });
      } finally {
        void qc.invalidateQueries({ queryKey: studioKeys.threads() });
      }
    },
    [qc, threadId],
  );

  // One active inline player per thread (W09-07): a reload puts it back under its card until another plays or it's closed.
  const [closed, setClosed] = React.useState(false);
  const saved = restore.data?.player;
  const active: Dock | null = React.useMemo(
    () => dock ?? (closed || !saved ? null : { edit_id: saved.edit_id, version: saved.version, at_ms: saved.at_ms, anchor: saved.anchor ?? null }),
    [closed, dock, saved],
  );
  const host: CardHost = React.useMemo(
    () => ({
      threadId,
      dock: (d) => {
        const anchor = d.anchor ?? lastCard.current;
        setDock({ ...d, anchor });
        if (d.at_ms != null) setSeekTo({ at: d.at_ms, nonce: Date.now() });
        void savePlayer(threadId, { edit_id: d.edit_id, version: d.version, at_ms: d.at_ms ?? 0, ...(anchor ? { anchor } : {}) }).catch(() => undefined);
        if (subjectId !== d.edit_id) void pin({ kind: 'edit', id: d.edit_id, version: d.version }, 'player');
      },
      seen: (anchor) => {
        lastCard.current = anchor;
      },
      seek: (ms) => setSeekTo({ at: ms, nonce: Date.now() }),
      attach: (a) => setAttached((list) => (list.some((x) => refKey(x.ref) === refKey(a.ref)) ? list : [...list, a])),
      pin: (ref) => void pin(ref, 'pick'),
      revise: (editId, version) => setRevise({ editId, version, via: 'card' }),
      markPosted: (editId) => setPosted(editId),
      subject: pinned,
      openedAt,
    }),
    [openedAt, pin, pinned, subjectId, threadId],
  );
  // The player sits under the card it was played from; one started from prose before any card has no anchor and sits under the subject bar.
  const player = React.useMemo(
    () =>
      active ? (
        <InlinePlayer
          key={`${active.edit_id}:${active.version}`}
          dock={active}
          seekTo={seekTo}
          threadId={threadId}
          onClose={() => {
            setDock(null);
            setClosed(true);
          }}
        />
      ) : null,
    [active, seekTo, threadId],
  );
  const hostWithPlayer: CardHost = React.useMemo(() => ({ ...host, inline: (anchor) => (active?.anchor && active.anchor === anchor ? player : null) }), [active, host, player]);

  // The subject's version and whether it has a player: bare times in the replies become timestamp chips only then (§6).
  const subjectDetail = useQuery({ ...editQuery(subjectId ?? ''), enabled: subjectKind === 'edit' && !!subjectId });
  const subjectVersion = subject?.version ?? subjectDetail.data?.edit.latest_version ?? null;
  const playable = !!subjectDetail.data?.versions.find((v) => v.number === subjectVersion)?.video_url;
  const dockedEdit = active?.edit_id ?? null;
  const refs = React.useMemo<ProseRefs>(
    () => ({
      onRef: (r) => {
        if (r.kind === 'edit') {
          const version = r.version ?? (r.id === subjectId ? subjectVersion : null);
          if (version != null) host.dock?.({ edit_id: r.id, version, at_ms: r.t ?? null });
          else host.pin?.({ kind: 'edit', id: r.id });
        } else if (r.kind === 'shot') host.attach?.({ ref: { kind: 'shot', id: r.id }, label: 'Shot' });
      },
      onTime:
        playable && subjectId && subjectVersion != null
          ? (ms) => (dockedEdit === subjectId ? host.seek?.(ms) : host.dock?.({ edit_id: subjectId, version: subjectVersion, at_ms: ms }))
          : undefined,
    }),
    [dockedEdit, host, playable, subjectId, subjectVersion],
  );

  useScreenContext({
    title: row?.title || 'Studio chat',
    summary: [subject ? `Subject: ${subjectInfo.name ?? refKey(subject)}` : null, active ? `Playing v${active.version}` : null].filter(Boolean).join('. ') || undefined,
    selectedIds: [subject ? refKey(subject) : null, ...attached.map((a) => refKey(a.ref))].filter((x): x is string => !!x),
    quickActions: subject
      ? [
          { label: 'Play the latest version', prompt: 'Play the latest version' },
          { label: 'Which notes are still open?', prompt: 'Which notes are still open?' },
        ]
      : [
          { label: 'What needs me?', prompt: 'What needs me?' },
          { label: "What's rendering?", prompt: "What's rendering?" },
        ],
  });

  if (threads.isPending) return <Skeleton lines={4} />;
  if (threads.error) return <StudioErrorLine error={threads.error} onRetry={() => void threads.refetch()} />;
  if (!row && (archived.isSuccess || archived.isError)) {
    return (
      <Empty data-testid="thread-not-found">
        <EmptyHeader>
          <EmptyTitle>Page not found</EmptyTitle>
          <EmptyDescription>There is no Studio chat at this address.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <ChatLayout>
      <CardHostContext.Provider value={hostWithPlayer}>
        <div ref={root} className="mx-auto flex w-full max-w-[760px] min-w-0 flex-col gap-3" data-testid="studio-thread" data-layout="studio-chat.messages" data-region="studio.chat.thread" onInputCapture={stopped.clear}>
          <ThreadHeader threadId={threadId} title={row?.title ?? ''} subject={subject} />
          {subject ? <SubjectBar subject={subject} onClear={() => void pin(null, 'clear')} /> : null}
          {active && !active.anchor ? player : null}
          <StudioCommands threadId={threadId} subject={subject} onRevise={(id, v) => setRevise({ editId: id, version: v, via: 'command' })} onPosted={setPosted} />
          {attached.length ? (
            <div className="flex flex-wrap items-center gap-1.5" data-testid="attached">
              <Muted>Attached</Muted>
              {attached.map((a) => (
                <Chip key={refKey(a.ref)} size="compact" pressed onRemove={() => setAttached((l) => l.filter((x) => refKey(x.ref) !== refKey(a.ref)))} removeLabel={`Remove ${a.label}`}>
                  {a.label}
                </Chip>
              ))}
              <Button size="sm" variant="ghost" onClick={() => setBeginWith(true)}>
                Use these shots in an edit
              </Button>
            </div>
          ) : null}
          {!status.ready('llm') && !status.isPending ? <NotSetUp dep="llm">Studio chat needs a model key.</NotSetUp> : null}
          {/* The page scrolls (no inner scroller); the composer stays at the bottom of this column over a fade. */}
          <ThreadColumn>
            <AgentThread threadId={threadId} autoFocus refs={refs} />
          </ThreadColumn>
          {stopped.on ? <Muted data-testid="stopped-line">Stopped. Actions already confirmed still ran; their receipts are above.</Muted> : null}
        </div>
      </CardHostContext.Provider>
      {revise ? <ThreadRevision editId={revise.editId} version={revise.version} via={revise.via} threadId={threadId} onClose={() => setRevise(null)} /> : null}
      {posted ? <MarkPostedDialog open onOpenChange={(o) => (!o ? setPosted(null) : undefined)} editId={posted} via="card" threadId={threadId} /> : null}
      {beginWith ? (
        <BeginEditDialog
          open
          onOpenChange={(o) => (!o ? setBeginWith(false) : undefined)}
          shootIds={[]}
          shots={attached.filter((a) => a.ref.kind === 'shot').map((a) => ({ shot_id: a.ref.id, label: a.label }))}
        />
      ) : null}
    </ChatLayout>
  );
}

/**
 * The thread in GladOS's column (W09-06): M05's thread grows with its
 * messages so the page scrolls, and its composer sticks to the bottom of
 * the column over a fade drawn from the page's own colour. The parity
 * harness measures the composer by its region tag, set here because the
 * composer is M05's.
 */
function ThreadColumn({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const tag = () => {
      const composer = el.querySelector<HTMLElement>('[data-slot="agent-thread"] > div:last-child');
      if (composer && composer.dataset.layout !== 'studio-chat.composer') {
        composer.dataset.layout = 'studio-chat.composer';
        composer.dataset.region = 'studio.chat.composer';
        composer.dataset.testid = composer.dataset.testid ?? 'studio-composer';
      }
    };
    tag();
    const mo = new MutationObserver(tag);
    mo.observe(el, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      data-studio-composer
      className="min-w-0 [&_[data-slot=agent-thread]]:h-auto [&_[data-slot=agent-thread]>div:last-child]:sticky [&_[data-slot=agent-thread]>div:last-child]:bottom-0 [&_[data-slot=agent-thread]>div:last-child]:z-10 [&_[data-slot=agent-thread]>div:last-child]:bg-gradient-to-t [&_[data-slot=agent-thread]>div:last-child]:from-g-bg [&_[data-slot=agent-thread]>div:last-child]:via-g-bg [&_[data-slot=agent-thread]>div:last-child]:to-transparent [&_[data-slot=agent-thread]>div:last-child]:px-0"
    >
      {children}
    </div>
  );
}

/**
 * Esc while the agent works stops the reply (§3.8, M05 run cancel). The
 * Studio thread owns this key, not M05: in the dock Escape closes the panel.
 * It presses the thread's own Stop, so the cancel is M05's; a dialog, sheet
 * or popover open anywhere keeps its Escape. After a stop the thread says
 * what still ran, until the next keystroke in the thread.
 */
function useEscStops(root: React.RefObject<HTMLDivElement | null>) {
  const [on, setOn] = React.useState(false);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const el = root.current;
      if (!el || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const active = document.activeElement;
      if (active && active !== document.body && !el.contains(active)) return;
      const stop = el.querySelector<HTMLButtonElement>('[data-slot="agent-thread"] [data-testid="stop"]');
      if (!stop) return;
      e.preventDefault();
      stop.click();
      setOn(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [root]);
  const clear = React.useCallback(() => setOn(false), []);
  return { on, clear };
}

/** The card's Revise and /revise in a thread: the dialog counts the target version's open notes (they are what it sends). */
function ThreadRevision({ editId, version, via, threadId, onClose }: { editId: string; version: number | null; via: 'card' | 'command'; threadId: string; onClose: () => void }) {
  const detail = useQuery(editQuery(editId));
  if (detail.isPending) return null;
  const v = version ?? detail.data?.edit.latest_version ?? null;
  const open = (detail.data?.notes ?? []).filter((n) => n.version === v && n.status === 'open').length;
  return <RevisionDialog open onOpenChange={(o) => (!o ? onClose() : undefined)} editId={editId} version={v} openNotes={open} via={via} threadId={threadId} styleId={detail.data?.edit.style_id} />;
}

function ThreadHeader({ threadId, title, subject }: { threadId: string; title: string; subject: Ref | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [editing, setEditing] = React.useState(false);
  const [value, setValue] = React.useState(title);
  const save = async () => {
    setEditing(false);
    const t = value.trim();
    if (!t || t === title) return;
    try {
      await patchThread(threadId, { title: t });
      void qc.invalidateQueries({ queryKey: studioKeys.threads() });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    }
  };
  const archive = async () => {
    try {
      await patchThread(threadId, { archived: true });
      void qc.invalidateQueries({ queryKey: studioKeys.threads() });
      toast({ title: 'Chat archived. All threads still finds it.', tone: 'ok' });
      void navigate({ to: '/studio' });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    }
  };
  return (
    <div className="flex items-center gap-2" data-testid="thread-header">
      {editing ? (
        <Input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
            if (e.key === 'Escape') setEditing(false);
          }}
          aria-label="Chat title"
          className="max-w-md"
        />
      ) : (
        <Button variant="ghost" className="min-w-0 shrink justify-start overflow-hidden truncate text-section font-light" onClick={() => (setValue(title), setEditing(true))} data-testid="thread-title" title="Rename">
          {title || 'New chat'}
        </Button>
      )}
      <span className="ms-auto flex items-center gap-1">
        {subject?.kind === 'edit' ? (
          <Button size="sm" variant="ghost" render={<Link to="/studio/videos/$id" params={{ id: subject.id }} />}>
            <ExternalLink /> Open edit
          </Button>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Chat actions" />}>
            <EllipsisVertical />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => (setValue(title), setEditing(true))}>Rename</DropdownMenuItem>
            <DropdownMenuItem onClick={() => void archive()}>Archive</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </div>
  );
}

/** The pinned subject (§3.6, §7.2): poster, name, stage and version, plus clear. It never changes silently. */
function SubjectBar({ subject, onClear }: { subject: Ref; onClear: () => void }) {
  const { name, gone, snapshot } = useRefName(subject);
  const stage = snapshot ? displayStage(snapshot as { display_stage?: string; stage?: string }) : null;
  return (
    <Card padding="sm" className="sticky top-0 z-10 flex items-center gap-3" data-testid="subject-bar" data-subject={subject.id}>
      {snapshot && typeof snapshot.poster_url === 'string' ? <img src={snapshot.poster_url} alt="" className="h-10 w-6 rounded-[4px] object-cover" /> : null}
      <span className="truncate text-[13px] text-g-ink">{name ?? 'Loading'}</span>
      {stage ? (
        <Badge size="xs" tone={stage.tone}>
          {stage.label}
        </Badge>
      ) : null}
      {subject.version != null ? <Badge size="xs" variant="outline">v{subject.version}</Badge> : null}
      {gone ? <Badge size="xs" variant="outline">No longer exists</Badge> : null}
      <Button size="icon-sm" variant="ghost" className="ms-auto" aria-label="Clear the subject" onClick={onClear}>
        <X />
      </Button>
    </Card>
  );
}

/**
 * The player dock (§3.6) and Note mode (§3.8): paused with the dock open,
 * Note at {clock} saves the text as a note on that version at that time
 * (studio_add_note, via note_mode), with a receipt and Undo.
 */
function InlinePlayer({ dock, seekTo, threadId, onClose }: { dock: Dock; seekTo: { at: number; nonce: number } | null; threadId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const detail = useQuery(editQuery(dock.edit_id));
  const player = React.useRef<PlayerHandle>(null);
  const [t, setT] = React.useState(dock.at_ms ?? 0);
  const [playing, setPlaying] = React.useState(false);
  const [mode, setMode] = React.useState<'note' | 'ask'>('note');
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const v = detail.data?.versions.find((x) => x.number === dock.version) ?? detail.data?.versions[detail.data.versions.length - 1];
  const notes = (detail.data?.notes ?? []).filter((n) => n.version === dock.version);
  const seek = React.useMemo(() => seekTo ?? (dock.at_ms != null ? { at: dock.at_ms, nonce: 0 } : null), [dock.at_ms, seekTo]);


  const saveNote = async () => {
    const body = note.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const out = await doAction({ tool: 'studio_add_note', args: { edit: dock.edit_id, version: dock.version, at_ms: Math.round(t), body }, via: 'note_mode', thread_id: threadId });
      setNote('');
      const id = out.action?.id ?? null;
      toast({
        title: `Note saved at ${clock(t)}`,
        tone: 'ok',
        ...(id ? { action: { label: 'Undo', onClick: () => void undoAction(id).then(() => qc.invalidateQueries({ queryKey: studioKeys.all }), (e) => toast({ title: messageOf(e), tone: 'err' })) } } : {}),
      });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };

  if (detail.isPending) return <Skeleton shape="well" className="h-60" />;
  if (detail.error) return <StudioErrorLine error={detail.error} onRetry={() => void detail.refetch()} />;
  const e = detail.data.edit;
  return (
    <Card padding="sm" className="flex flex-col gap-3" data-testid="player-dock" data-inline="" data-edit={dock.edit_id} data-version={dock.version}>
      <div className="flex items-center gap-2">
        <span className="truncate text-[13px] font-medium text-g-ink">
          {e.name} · v{dock.version}
        </span>
        <Button size="icon-sm" variant="ghost" className="ms-auto" aria-label="Close the player" onClick={onClose}>
          <X />
        </Button>
      </div>
      {/* At most 46vh tall (W09-07): the width follows from the ratio. */}
      <div className="mx-auto w-full" style={{ maxWidth: `calc(46vh * ${e.format === 'short-form' ? 9 / 16 : 16 / 9})` }} data-testid="inline-player-frame">
        <StudioPlayer
          ref={player}
          src={v?.video_url}
          poster={v?.poster_url}
          ratio={e.format === 'short-form' ? 9 / 16 : 16 / 9}
          notes={notes}
          seekTo={seek}
          keyboard="focus"
          onTime={setT}
          onPlayingChange={(p) => {
            setPlaying(p);
            setMode(p ? 'ask' : 'note');
          }}
          label={`${e.name} v${dock.version}`}
        />
      </div>
      <Muted>
        {notes.filter((n) => isOpenNote(n.status)).length} open {notes.filter((n) => isOpenNote(n.status)).length === 1 ? 'note' : 'notes'} on v{dock.version}
      </Muted>
      {!playing ? (
        <div className="flex flex-col gap-2" data-testid="note-mode" data-mode={mode}>
          <ToggleGroup size="sm" value={[mode]} onValueChange={(x) => x[0] && setMode(x[0] as 'note' | 'ask')} aria-label="Note or Ask">
            <ToggleGroupItem value="note">Note at {clock(t)}</ToggleGroupItem>
            <ToggleGroupItem value="ask">Ask</ToggleGroupItem>
          </ToggleGroup>
          {mode === 'note' ? (
            <Textarea
              value={note}
              onChange={(x) => setNote(x.target.value)}
              maxLength={LIMITS.note}
              autosize
              placeholder={`Type a note at ${clock(t)}. Enter saves it.`}
              aria-label={`Note at ${clock(t)}`}
              disabled={busy || e.stage === 'posted'}
              onKeyDown={(x) => {
                if (x.key === 'Enter' && !x.shiftKey) {
                  x.preventDefault();
                  void saveNote();
                }
              }}
              data-testid="note-input"
            />
          ) : (
            <Muted>Ask in the chat below.</Muted>
          )}
        </div>
      ) : null}
    </Card>
  );
}
