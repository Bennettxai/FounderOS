import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { AudioLines, Mic, Plus } from 'lucide-react';
import { Ask } from '@/components/ui/ask';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Chip } from '@/components/ui/chip';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { Suggestion, Suggestions } from '@/components/ui/suggestion';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { BoardSetupLink, SetupLink } from '@/modules/connections/public';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ChatLayout } from './chat-layout';
import { useScreenContext } from '@/modules/agents/public';
import { briefQuery, createThread, postThreadMessage, refsQuery, studioKeys, type Brief, type Ref, type ThreadRow } from './api';
import { type StudioSearch } from './nav';
import { BRIEF_LINES, age, briefLines, parseRef, refKey } from './model';
import { MyWork } from './sheets/team';
import { atLeast, messageOf, useStudioRole, useStudioStatus } from './states';

const SUGGESTIONS = ['What needs me?', "What's rendering?", 'Find a night shot of me walking'];

/** Narrow windows (390 px): the brief collapses to count chips (§3.5). */
export function useNarrow(px = 480) {
  const q = `(max-width: ${px}px)`;
  const [narrow, setNarrow] = React.useState(() => typeof window !== 'undefined' && window.matchMedia?.(q).matches);
  React.useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return;
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [q]);
  return narrow;
}

/** The subject chip's name from live refs (or the ref itself while loading). */
export function useRefName(ref: Ref | null): { name: string | null; gone: boolean; snapshot: Record<string, unknown> | null } {
  const key = ref ? refKey(ref) : '';
  const q = useQuery({ ...refsQuery(key ? [key] : []), enabled: !!key });
  const item = q.data?.items[0];
  const snap = (item?.snapshot ?? null) as Record<string, unknown> | null;
  const name = snap && typeof snap.name === 'string' ? snap.name : snap && typeof snap.caption === 'string' ? snap.caption : null;
  return { name, gone: !!item && !item.exists, snapshot: snap };
}

/**
 * The chat landing (§3.5): the fresh-install checklist, the Needs-you brief,
 * the composer (focused on load) and the recent threads. The thread is made
 * on the first send, so the landing never leaves empty threads behind. A
 * member gets My work instead (SC6).
 */
export function StudioLanding() {
  const { role, isPending } = useStudioRole();
  if (isPending) return <Skeleton lines={4} />;
  if (role && !atLeast(role, 'manager')) return <MyWork />;
  return <ChatLanding />;
}

function ChatLanding() {
  const search = useSearch({ strict: false }) as StudioSearch;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const status = useStudioStatus();
  const brief = useQuery(briefQuery);
  const about = parseRef(search.about);
  const aboutInfo = useRefName(about);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const modelReady = status.ready('llm');

  const warned = React.useRef(false);
  React.useEffect(() => {
    if (about && aboutInfo.gone && !warned.current) {
      warned.current = true;
      toast({ title: about.kind === 'shot' ? 'That shot no longer exists' : 'That video no longer exists', tone: 'warn' });
      void navigate({ to: '/studio', search: {}, replace: true });
    }
  }, [about, aboutInfo.gone, navigate]);

  useScreenContext({
    title: 'Studio',
    summary: brief.data ? briefSummary(brief.data) : undefined,
    selectedIds: about ? [refKey(about)] : [],
    quickActions: [
      { label: 'What needs me?', prompt: 'What needs me?' },
      { label: "What's rendering?", prompt: "What's rendering?" },
    ],
  });

  const send = async (value: string) => {
    const content = value.trim();
    if (!content) return;
    setBusy(true);
    setError(null);
    try {
      const subject = about && about.kind === 'edit' && !aboutInfo.gone ? about : null;
      const attach = about && about.kind === 'shot' && !aboutInfo.gone ? [about] : [];
      const t = await createThread({ about: subject, attach });
      await postThreadMessage(t.thread_id, content);
      void qc.invalidateQueries({ queryKey: studioKeys.threads() });
      void qc.invalidateQueries({ queryKey: ['threads'] });
      void navigate({ to: '/studio/t/$threadId', params: { threadId: t.thread_id } });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ChatLayout>
      <div className="flex min-h-[calc(100vh-196px)] flex-col justify-center pb-[26vh]" data-testid="studio-landing">
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-4" data-layout="studio-chat.prompt" data-region="studio.chat.prompt" data-studio-composer>
          <h2 className="m-0 text-center text-[28px] font-semibold leading-tight text-g-ink">What do you need?</h2>
          {/* The hero composer (W09-04, kit L-W09-1): a 76 px field, + on the left, Dictate, Voice mode and Send on the right. */}
          <div data-depends="llm">
            <Ask
              size="hero"
              label="Ask Studio"
              value={text}
              onValueChange={setText}
              onSubmit={(v) => void send(v)}
              placeholder="Ask about any video, find footage, request a revision"
              busy={busy}
              error={error}
              disabled={!modelReady}
              disabledReason={modelReady ? undefined : 'Studio chat needs a model key.'}
              autoFocus
              leading={
                <Button size="icon-sm" variant="ghost" aria-label="Attach footage" render={<Link to="/studio/footage" />} data-testid="composer-attach">
                  <Plus />
                </Button>
              }
              actions={
                <>
                  {/* No speech service is wired yet: both say so instead of pretending to listen. */}
                  <Button size="icon-sm" variant="ghost" aria-label="Dictate" disabled disabledReason="Dictation isn't available yet." data-testid="composer-dictate">
                    <Mic />
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label="Voice mode" disabled disabledReason="Voice mode isn't available yet." data-testid="composer-voice">
                    <AudioLines />
                  </Button>
                </>
              }
              attachments={
                about && !aboutInfo.gone ? (
                  <span className="flex items-center gap-2" data-testid="landing-subject">
                    <Muted>{about.kind === 'shot' ? 'Attached' : 'About'}</Muted>
                    <Chip size="compact" pressed onRemove={() => void navigate({ to: '/studio', search: {}, replace: true })} removeLabel="Clear">
                      {aboutInfo.name ?? 'Loading'}
                    </Chip>
                  </span>
                ) : undefined
              }
              suggestions={
                modelReady ? (
                  <Suggestions onSelect={(v) => (v === SUGGESTIONS[0] ? void send(String(v)) : setText(String(v)))} label="Try">
                    {SUGGESTIONS.map((x) => (
                      <Suggestion key={x} value={x}>
                        {x}
                      </Suggestion>
                    ))}
                  </Suggestions>
                ) : undefined
              }
            />
          </div>
          {/* The status row: the model's state and the setup checklist (its "n of 3" counts Studio's own steps, not a connection's data). */}
          <StatusRow />
        </div>
      </div>
    </ChatLayout>
  );
}

/** The status row (W09-04): the model's state, Not configured with Set up when there is none, and "Setup n of 3" until Studio is ready. */
function StatusRow() {
  const status = useStudioStatus();
  const ready = status.ready('llm');
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="chat-status-row">
      {status.isPending ? null : ready ? (
        <Badge size="sm" variant="outline" tone="ok" data-testid="model-state">
          Model ready
        </Badge>
      ) : (
        <span className="flex items-center gap-2" data-testid="model-not-configured">
          <Badge size="sm" variant="outline">
            Not configured
          </Badge>
          <SetupLink slug="llm" />
        </span>
      )}
      <Checklist />
    </div>
  );
}

function briefSummary(b: Brief): string {
  const lines = briefLines(b.lines);
  return lines.length ? lines.map((l) => `${BRIEF_LINES[l.key] ?? l.key}: ${l.count}`).join('; ') : 'Nothing needs you right now';
}

/** The fresh-install checklist (W09-05): one "Setup n of 3" link, until done, opening the three lines and their Set up links. */
function Checklist() {
  const status = useStudioStatus();
  const c = status.data?.checklist;
  if (!c || (c.footage && c.machine && c.pipeline)) return null;
  const rows: { done: boolean; title: string; action: React.ReactNode }[] = [
    {
      done: c.footage,
      title: 'Add footage: connect Google Drive or upload',
      action: (
        <Button size="sm" variant="outline" render={<Link to="/studio/footage" search={{ tab: 'sources' } as never} />}>
          Set up
        </Button>
      ),
    },
    {
      done: c.machine,
      title: 'Add a machine: register your Mac or add a cloud worker',
      action: (
        <Button size="sm" variant="outline" render={<Link to="/studio/queue" />}>
          Set up
        </Button>
      ),
    },
    { done: c.pipeline, title: 'Set up the render pipeline', action: <BoardSetupLink hint="Set GLASSJAW_PIPELINE_REPO and GLASSJAW_PIPELINE_SHA (docs/founderos/SETUP.md, Studio)." /> },
  ];
  const done = rows.filter((r) => r.done).length;
  return (
    <Popover>
      <PopoverTrigger render={<Button size="sm" variant="ghost" data-testid="studio-checklist" />}>Setup {done} of 3</PopoverTrigger>
      <PopoverContent className="w-96" data-testid="studio-checklist-lines">
        <ItemGroup>
          {rows.map((r) => (
            <Item key={r.title} size="sm" data-done={r.done ? '' : undefined}>
              <ItemContent>
                <Checkbox checked={r.done} readOnly aria-readonly tabIndex={-1}>
                  {r.title}
                </Checkbox>
              </ItemContent>
              {!r.done ? <ItemActions>{r.action}</ItemActions> : null}
            </Item>
          ))}
        </ItemGroup>
      </PopoverContent>
    </Popover>
  );
}

/** Thread rows: title, subject chip, time (§3.5, the threads sheet). */
export function ThreadRows({ rows }: { rows: ThreadRow[] }) {
  const navigate = useNavigate();
  return (
    <ItemGroup divided>
      {rows.map((t) => (
        <Item key={t.thread_id} size="sm" onClick={() => void navigate({ to: '/studio/t/$threadId', params: { threadId: t.thread_id } })} data-testid="thread-row">
          <ItemContent>
            <ItemTitle className="flex items-center gap-2">
              {t.title || 'New chat'}
              {t.unread ? (
                <Badge size="xs" tone="accent" data-testid="thread-unread">
                  {t.unread}
                </Badge>
              ) : null}
            </ItemTitle>
            <ItemDescription className="truncate">{t.preview}</ItemDescription>
          </ItemContent>
          <ItemActions>
            {t.subject ? <SubjectName subject={t.subject} /> : null}
            <Muted>{age(t.last_message_at) ?? ''}</Muted>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
}

function SubjectName({ subject }: { subject: Ref }) {
  const { name } = useRefName(subject);
  return (
    <Badge size="xs" variant="outline">
      {name ?? subject.kind}
    </Badge>
  );
}
