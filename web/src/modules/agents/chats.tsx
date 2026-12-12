import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Brain, MessageSquarePlus, PanelLeftClose, PanelLeftOpen, Users } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { SearchInput } from '@/components/ui/input-group';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import { agentsQuery, commitThread, keys, openDirect, patchThread, threadContextQuery, threadsQuery, type Thread } from './api';
import { AgentThread } from './agent-thread';
import { AgentAvatar } from '@/avatars';
import { useAvatarAgents } from './avatar-edit';
import { useScreenContext } from './screen-context';
import { orderThreads } from './thread-state';

/**
 * /chat (M05 §3.3, U04): the Conversations rail (team pinned first, then
 * direct threads newest first; search; New chat) and the thread pane with
 * the memory toggle and "Save to brain now". At 390 px it is two views, the
 * rail and the thread, with a back button.
 */
export const RAIL_KEY = 'fos-chat-rail';
export const PREVIEW_CAP = 120;

function readRail(): boolean {
  try {
    return localStorage.getItem(RAIL_KEY) !== 'closed';
  } catch {
    return true;
  }
}

/** The rail's rows: team first, then newest; the search filters on the client. */
export function railThreads(list: Thread[], q: string): Thread[] {
  const t = q.trim().toLowerCase();
  return orderThreads(list).filter((x) => !t || threadName(x).toLowerCase().includes(t) || (x.preview ?? '').toLowerCase().includes(t));
}

export function threadName(t: Pick<Thread, 'kind' | 'agent' | 'title'>): string {
  return t.kind === 'team' ? 'Team' : (t.agent?.name ?? t.title ?? 'Direct chat');
}

function preview(t: Thread): string {
  const p = (t.preview ?? '').slice(0, PREVIEW_CAP);
  return p || 'No messages yet';
}

export function ChatsScreen({ threadId, onThread }: { threadId: string | null; onThread: (id: string | null) => void }) {
  const qc = useQueryClient();
  const threads = useQuery(threadsQuery);
  const agents = useQuery(agentsQuery);
  const [q, setQ] = React.useState('');
  const [rail, setRail] = React.useState(readRail);
  const [picking, setPicking] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const look = useAvatarAgents();
  const statusOf = (id: string) => agents.data?.find((a) => a.id === id)?.status;
  useScreenContext({ title: 'Chat', selectedIds: threadId ? [threadId] : [] }, '/chat');
  const list = threads.data ?? [];
  const team = list.find((t) => t.kind === 'team');
  const current = list.find((t) => t.id === threadId) ?? (threadId ? undefined : team);
  const withThread = new Set(list.filter((t) => t.kind === 'direct' && !t.context_key).map((t) => t.agent?.id));
  const startable = (agents.data ?? []).filter((a) => a.status !== 'archived' && !withThread.has(a.id));
  const rows = railThreads(list, q);
  const direct = list.filter((t) => t.kind === 'direct');
  const toggleRail = () => {
    setRail((open) => {
      try {
        localStorage.setItem(RAIL_KEY, open ? 'closed' : 'open');
      } catch {
        /* storage off: the rail still toggles */
      }
      return !open;
    });
  };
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
    <Page data-module="chat">
      <PageHeader data-region="chat.header" title="Chat" caption="The team thread and your direct chats. Start with @agent to pick who answers; /dispatch hands work off." />
      <PageBody>
        <Card className="flex h-[calc(100dvh-14rem)] min-h-[420px] overflow-hidden p-0" data-testid="chats" data-view={threadId ? 'thread' : 'rail'}>
          <Collapsible open={rail} className={['shrink-0', threadId ? 'max-md:hidden' : 'max-md:flex max-md:w-full'].join(' ')}>
            <CollapsibleContent className="flex h-full w-72 flex-col gap-2 p-3 shadow-[inset_-1px_0_0_var(--g-line)] max-md:w-full" data-testid="chat-rail" data-region="chat.rail">
              <div className="flex items-center gap-2">
                <span className="flex-1 text-[13.5px] font-medium text-g-ink">Conversations</span>
                <Button size="sm" variant="outline" onClick={() => setPicking(true)} data-testid="new-chat">
                  <MessageSquarePlus /> New chat
                </Button>
              </div>
              <SearchInput value={q} onValueChange={setQ} placeholder="Search chats" aria-label="Search chats" />
              {threads.isPending ? (
                <Skeleton lines={4} />
              ) : threads.error ? (
                <ErrorLine
                  action={
                    <Button size="sm" variant="ghost" onClick={() => void threads.refetch()}>
                      Retry
                    </Button>
                  }
                >
                  {threads.error.message}
                </ErrorLine>
              ) : (
                <ScrollArea className="min-h-0 flex-1">
                  <ItemGroup>
                    {rows.map((t) => (
                      <Item
                        key={t.id}
                        size="sm"
                        interactive
                        selected={current?.id === t.id}
                        onClick={() => onThread(t.kind === 'team' ? null : t.id)}
                        data-testid="rail-thread"
                        data-kind={t.kind}
                        data-thread={t.id}
                        data-agent-id={t.kind === 'team' ? undefined : t.agent?.id}
                      >
                        {t.kind === 'team' || !t.agent ? (
                          <Avatar size="sm">
                            <AvatarFallback>
                              <Users className="size-3.5" />
                            </AvatarFallback>
                          </Avatar>
                        ) : (
                          <AgentAvatar agent={look(t.agent)} size="sm" derive={{ status: statusOf(t.agent.id) }} decorative />
                        )}
                        <ItemContent>
                          <ItemTitle className="flex items-center gap-1.5">
                            <span className="truncate">{threadName(t)}</span>
                            {t.kind === 'team' ? (
                              <Badge size="xs" variant="outline">
                                Pinned
                              </Badge>
                            ) : null}
                          </ItemTitle>
                          <ItemDescription className="line-clamp-1" data-testid="rail-preview">
                            {t.last_role && t.last_role !== 'user' ? `${t.last_role === 'assistant' ? (t.agent?.name ?? 'Agent') : t.last_role}: ` : ''}
                            {preview(t)}
                          </ItemDescription>
                        </ItemContent>
                        <span className="text-faint tabular-nums text-g-muted" aria-label={`${t.message_count} messages`}>
                          {t.message_count}
                        </span>
                      </Item>
                    ))}
                  </ItemGroup>
                  {direct.length === 0 ? (
                    <Empty inline data-testid="chats-empty">
                      <EmptyHeader>
                        <EmptyTitle>No direct chats yet. Start one with New chat.</EmptyTitle>
                        <EmptyDescription>{agents.data && agents.data.every((a) => a.builtin) ? 'With no agents yet, the Conductor answers the team thread.' : ' '}</EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : rows.length === 0 ? (
                    <Muted>No chat matches.</Muted>
                  ) : null}
                </ScrollArea>
              )}
              {error ? <ErrorLine live>{error}</ErrorLine> : null}
            </CollapsibleContent>
          </Collapsible>
          <div className={['flex min-w-0 flex-1 flex-col', threadId ? '' : 'max-md:hidden'].join(' ')} data-region="chat.thread">
            <ThreadHeader thread={current} rail={rail} onToggleRail={toggleRail} onBack={() => onThread(null)} showBack={!!threadId} />
            <div className="min-h-0 flex-1">{current ? <AgentThread key={current.id} threadId={current.id} autoFocus /> : threads.isPending ? <Skeleton lines={3} /> : <AgentThread />}</div>
          </div>
        </Card>
      </PageBody>
      <CommandDialog open={picking} onOpenChange={setPicking} title="New chat">
        <CommandInput placeholder="Chat with..." aria-label="Pick an agent" />
        <CommandList>
          <CommandEmpty>{startable.length ? 'No agent matches.' : 'Every agent already has a chat with you.'}</CommandEmpty>
          <CommandGroup heading="Agents">
            {startable.map((a) => (
              <CommandItem key={a.id} value={a.name} keywords={[a.slug, a.role]} onSelect={() => void start(a.id)} data-testid="new-chat-agent" data-agent-id={a.id}>
                <AgentAvatar agent={a} size="xs" derive={{ status: a.status }} decorative />
                {a.name}
                <span className="ms-auto text-faint text-g-muted">{a.role}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </Page>
  );
}

/** The thread pane's header (§3.3): kind, agent, memory toggle, Save to brain now. */
function ThreadHeader({ thread, rail, onToggleRail, onBack, showBack }: { thread: Thread | undefined; rail: boolean; onToggleRail: () => void; onBack: () => void; showBack: boolean }) {
  const qc = useQueryClient();
  const ctx = useQuery(threadContextQuery);
  const [busy, setBusy] = React.useState(false);
  const memory = ctx.data?.memory_state;
  const brain = memory === 'ready' || memory === 'fake';
  if (!thread) return null;
  const save = async () => {
    setBusy(true);
    try {
      const r = await commitThread(thread.id);
      toast.success(r.skipped ? 'Nothing new to save' : `Saved ${r.committed} message${r.committed === 1 ? '' : 's'} to the brain`);
      void qc.invalidateQueries({ queryKey: keys.list });
    } catch (e) {
      toast.error("It wasn't saved", { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const toggle = async (on: boolean) => {
    try {
      await patchThread(thread.id, { memory_enabled: on });
      void qc.invalidateQueries({ queryKey: keys.list });
    } catch (e) {
      toast.error("Memory didn't change", { description: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 shadow-[inset_0_-1px_0_var(--g-line)]" data-testid="thread-header">
      {showBack ? (
        <Button size="sm" variant="ghost" className="md:hidden" onClick={onBack} data-testid="chat-back">
          <ArrowLeft /> Chats
        </Button>
      ) : null}
      <Button size="icon-sm" variant="ghost" className="max-md:hidden" aria-label={rail ? 'Hide the conversations' : 'Show the conversations'} onClick={onToggleRail} data-testid="rail-toggle">
        {rail ? <PanelLeftClose /> : <PanelLeftOpen />}
      </Button>
      <Badge size="xs" variant="outline">
        {thread.kind === 'team' ? 'Team thread' : 'Direct chat'}
      </Badge>
      <span className="min-w-0 flex-1 truncate text-cap text-g-muted">{thread.kind === 'team' ? 'Every member reads it.' : `Only you see this chat with ${thread.agent?.name ?? 'the agent'}.`}</span>
      {brain ? (
        <>
          <label className="flex items-center gap-1.5 text-cap text-g-muted">
            <Brain className="size-3.5" />
            Memory
            <Switch size="sm" aria-label="Save this chat to the brain" checked={thread.memory_enabled} onCheckedChange={(on) => void toggle(on)} data-testid="memory-toggle" />
          </label>
          <Button size="sm" variant="outline" busy={busy} disabled={!thread.memory_enabled} disabledReason={thread.memory_enabled ? undefined : 'Memory is off for this chat'} onClick={() => void save()} data-testid="save-to-brain">
            Save to brain now
          </Button>
          {memory === 'fake' ? (
            <Badge size="xs" tone="warn" variant="outline">
              Fake brain
            </Badge>
          ) : null}
        </>
      ) : memory ? (
        <span className="flex items-center gap-2" data-testid="memory-not-set-up" data-depends="optimalengine">
          <Badge size="xs" variant="outline">
            {memory === 'error' ? 'Brain error' : 'Brain not set up'}
          </Badge>
          {memory === 'error' ? null : <SetupLink slug="optimalengine" />}
        </span>
      ) : null}
    </div>
  );
}
