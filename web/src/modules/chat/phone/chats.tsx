import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquarePlus, Users } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { ErrorLine } from '@/components/ui/error-line';
import { Page } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { AgentAvatar } from '@/avatars';
import { AgentThread } from '@/modules/agents/agent-thread';
import { agentsQuery, keys, openDirect, threadsQuery, type Thread } from '@/modules/agents/api';
import { useAvatarAgents } from '@/modules/agents/avatar-edit';
import { railThreads, threadName } from '@/modules/agents/chats';
import { useOnline } from '@/pwa/runtime';

/**
 * Chats on a phone (W14-09; W14 §4.3 "Chats"). The list fills the column (as
 * GladOS does at 390, R01 §15); tapping a conversation opens it full screen
 * with the composer pinned to the bottom, above the keyboard and the safe
 * area. iOS drops the thread's SSE stream in the background, so coming back
 * to the front reopens it (the thread remounts on `visibilitychange`, and
 * the stream resumes after the latest message). Data and behaviour are
 * W05's: this is a layout over AgentThread.
 */

function lastUpdated(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function PhoneChats({ threadId, onThread }: { threadId: string | null; onThread: (id: string | null) => void }) {
  return threadId ? <PhoneThread threadId={threadId} /> : <PhoneChatList onThread={onThread} />;
}

function PhoneChatList({ onThread }: { onThread: (id: string | null) => void }) {
  const qc = useQueryClient();
  const threads = useQuery(threadsQuery);
  const agents = useQuery(agentsQuery);
  const online = useOnline();
  const look = useAvatarAgents();
  const [picking, setPicking] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const list = threads.data ?? [];
  const rows = railThreads(list, '');
  const withThread = new Set(list.filter((t) => t.kind === 'direct' && !t.context_key).map((t) => t.agent?.id));
  const startable = (agents.data ?? []).filter((a) => a.status !== 'archived' && !withThread.has(a.id));

  const start = async (agentId: string) => {
    setPicking(false);
    setError(null);
    try {
      const t = await openDirect(agentId, null);
      await qc.invalidateQueries({ queryKey: keys.list });
      onThread(t.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Page data-module="chat" data-testid="phone-chats" className="gap-3">
      <div className="flex items-center gap-2">
        <p className="m-0 flex-1 text-cap text-g-muted">{!online && threads.data ? `Last updated ${lastUpdated(threads.dataUpdatedAt)}` : 'The team thread and your direct chats.'}</p>
        <Button variant="outline" size="sm" className="min-h-11" onClick={() => setPicking(true)} disabled={!online || !agents.data} data-testid="new-chat">
          <MessageSquarePlus className="size-4" /> New chat
        </Button>
      </div>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      {threads.isPending ? (
        <Skeleton lines={4} />
      ) : threads.error && !threads.data ? (
        <ErrorLine
          action={
            <Button size="sm" variant="ghost" className="min-h-11" onClick={() => void threads.refetch()}>
              Retry
            </Button>
          }
        >
          {threads.error.message}
        </ErrorLine>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="phone-chat-list">
          {rows.map((t) => (
            <li key={t.id}>
              <ThreadRow t={t} look={look} onOpen={() => onThread(t.id)} />
            </li>
          ))}
        </ul>
      )}
      <Drawer open={picking} onOpenChange={setPicking}>
        <DrawerContent data-testid="new-chat-sheet">
          <DrawerHeader>
            <DrawerTitle>New chat</DrawerTitle>
          </DrawerHeader>
          <ul className="m-0 flex list-none flex-col p-0 px-4 pb-6">
            {startable.length ? (
              startable.map((a) => (
                <li key={a.id}>
                  <Button variant="ghost" className="min-h-12 w-full justify-start gap-3 text-body" onClick={() => void start(a.id)} data-testid="new-chat-agent" data-agent-id={a.id}>
                    <AgentAvatar agent={a} size="xs" derive={{ status: a.status }} decorative />
                    {a.name}
                    <span className="ms-auto text-cap text-g-muted">{a.role}</span>
                  </Button>
                </li>
              ))
            ) : (
              <li className="py-3 text-body text-g-muted">Every agent already has a chat with you.</li>
            )}
          </ul>
        </DrawerContent>
      </Drawer>
    </Page>
  );
}

function ThreadRow({ t, look, onOpen }: { t: Thread; look: ReturnType<typeof useAvatarAgents>; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="flex min-h-16 w-full items-center gap-3 rounded-card px-2 py-2 text-start outline-none glass-transition focus-visible:glass-focus active:bg-[var(--gl-row-hover-bg)]" data-testid="phone-chat-row" data-thread={t.id} data-kind={t.kind}>
      {t.kind === 'team' || !t.agent ? (
        <Avatar size="md">
          <AvatarFallback>
            <Users className="size-4" />
          </AvatarFallback>
        </Avatar>
      ) : (
        <AgentAvatar agent={look(t.agent)} size="md" decorative />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-body text-g-ink">{threadName(t)}</span>
        <span className="line-clamp-1 text-cap text-g-muted">{(t.preview ?? '').slice(0, 140) || 'No messages yet'}</span>
      </span>
      <span className="flex-none text-faint tabular-nums text-g-muted" aria-label={`${t.message_count} messages`}>
        {t.message_count}
      </span>
    </button>
  );
}

/** The visual viewport's height: the keyboard shrinks it on a phone, so the composer stays above it. */
function useViewportHeight(): number | null {
  const [h, setH] = React.useState<number | null>(() => (typeof window !== 'undefined' ? (window.visualViewport?.height ?? window.innerHeight) : null));
  React.useEffect(() => {
    const vv = window.visualViewport;
    const on = () => setH(vv?.height ?? window.innerHeight);
    vv?.addEventListener('resize', on);
    window.addEventListener('resize', on);
    return () => {
      vv?.removeEventListener('resize', on);
      window.removeEventListener('resize', on);
    };
  }, []);
  return h;
}

/** Bumps each time the app comes back to the front (iOS has dropped the stream by then). */
export function useResume(): number {
  const [n, setN] = React.useState(0);
  React.useEffect(() => {
    let hidden = document.visibilityState === 'hidden';
    const on = () => {
      if (document.visibilityState === 'hidden') hidden = true;
      else if (hidden) {
        hidden = false;
        setN((x) => x + 1);
      }
    };
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return n;
}

function PhoneThread({ threadId }: { threadId: string }) {
  const h = useViewportHeight();
  const resume = useResume();
  const top = React.useRef<HTMLDivElement | null>(null);
  const [offset, setOffset] = React.useState(56);
  React.useLayoutEffect(() => {
    const el = top.current;
    if (el) setOffset(Math.max(0, el.getBoundingClientRect().top + window.scrollY));
  }, []);
  return (
    <div
      ref={top}
      data-testid="phone-thread"
      data-resume={resume}
      className="flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]"
      style={{ height: h ? `${Math.max(320, h - offset)}px` : `calc(100dvh - ${offset}px)` }}
    >
      <AgentThread key={`${threadId}:${resume}`} threadId={threadId} className="h-full" />
    </div>
  );
}
