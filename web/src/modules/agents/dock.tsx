import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from '@tanstack/react-router';
import { Brain, Columns3 } from 'lucide-react';
import { Ask } from '@/components/ui/ask';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dock } from '@/components/ui/dock';
import { dockReserveRef } from '@/app/shell/dock-reserve';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SheetPanel } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useChatDock } from '@/lib/chat-dock';
import { SetupLink } from '@/modules/connections/public';
import { dockQuery, keys, postMessage, saveDockWidth, teamThreadQuery, threadContextQuery, threadsQuery, type ThreadContext } from './api';
import { AgentAvatar } from '@/avatars';
import { AgentThread } from './agent-thread';
import { useAvatarAgents } from './avatar-edit';
import { screenBody, useCurrentScreenContext } from './screen-context';
import { orderThreads } from './thread-state';
import { QuickActions, modelLabel } from './thread-view';

/** P2 snap widths (§3.1); the panel's edge also drags from 300 to 760. */
export const DOCK_WIDTHS = [300, 380, 560, 760] as const;
export const DOCK_WIDTH_DEFAULT = 380;
export const DOCK_WIDTH_COOKIE = 'fos-dock-width';

export function clampWidth(n: number): number {
  if (!Number.isFinite(n)) return DOCK_WIDTH_DEFAULT;
  return Math.round(Math.min(760, Math.max(300, n)));
}

/**
 * The width, from its cookie mirror for the first paint. The store is the
 * person's BusinessOS user settings (GET/PUT /threads/dock, fos_dock_width):
 * the panel reads it once and writes every change back.
 */
export function readDockWidth(): number {
  if (typeof document === 'undefined') return DOCK_WIDTH_DEFAULT;
  const m = document.cookie.match(new RegExp(`(?:^|; )${DOCK_WIDTH_COOKIE}=(\\d+)`));
  return m ? clampWidth(Number(m[1])) : DOCK_WIDTH_DEFAULT;
}

export function writeDockWidth(px: number) {
  document.cookie = `${DOCK_WIDTH_COOKIE}=${clampWidth(px)}; path=/; max-age=31536000; samesite=lax`;
}

/** Which thread the dock shows: null is the team thread. */
let selected: string | null = null;
const selListeners = new Set<() => void>();
export function setDockThread(id: string | null) {
  selected = id;
  selListeners.forEach((l) => l());
}
function useDockThread(): [string | null, (id: string | null) => void] {
  const v = React.useSyncExternalStore(
    (l) => {
      selListeners.add(l);
      return () => selListeners.delete(l);
    },
    () => selected,
    () => null,
  );
  return [v, setDockThread];
}

function memoryLabel(ctx: ThreadContext | undefined, enabled: boolean | undefined): { label: string; tone: 'neutral' | 'ok' | 'warn' | 'err'; setup: boolean } {
  // Not read yet: say nothing about the brain rather than "not set up".
  if (!ctx) return { label: 'Memory', tone: 'neutral', setup: false };
  switch (ctx.memory_state) {
    case 'ready':
      return { label: enabled === false ? 'Memory off' : 'Memory on', tone: enabled === false ? 'neutral' : 'ok', setup: false };
    case 'fake':
      return { label: enabled === false ? 'Memory off' : 'Memory on (fake brain)', tone: 'warn', setup: false };
    case 'error':
      return { label: 'Brain error', tone: 'err', setup: false };
    default:
      return { label: 'Brain not set up', tone: 'neutral', setup: true };
  }
}

function routeTitle(pathname: string): string {
  const seg = pathname.split('/').filter(Boolean)[0];
  return seg ? seg[0]!.toUpperCase() + seg.slice(1) : 'Home';
}

/**
 * The collapsed dock (§3.1): a bottom-centre bar with the composer and up to
 * four quick actions from the screen's context. Sending opens the panel on
 * the team thread. With no model provider the composer is disabled, with
 * "Agent chat needs a model key." and a Set up link.
 */
export function ChatDockBar() {
  const { open, setOpen } = useChatDock();
  const qc = useQueryClient();
  const location = useLocation();
  const screen = useCurrentScreenContext();
  const ctx = useQuery(threadContextQuery);
  const model = modelLabel(ctx.data);
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  if (open) return null;
  const quick = screen && screen.route === location.pathname ? (screen.quickActions ?? []) : [];
  const send = async (value: string) => {
    const content = value.trim();
    if (!content) return;
    setBusy(true);
    setError(null);
    try {
      const team = await qc.fetchQuery(teamThreadQuery);
      await postMessage(team.id, content, screenBody(screen, { route: location.pathname, title: routeTitle(location.pathname) }));
      setText('');
      setDockThread(null);
      void qc.invalidateQueries({ queryKey: keys.messages(team.id) });
      setOpen(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const notSetUp = ctx.data && !model.configured;
  return (
    // W02-10: the kit's fixed Dock centres in the content column, never over the sidebar (L-W02-1).
    // CR21's screens stand it down through data-fos-chat-bar; W03-29's reserve follows its box.
    <Dock ref={dockReserveRef} position="fixed" label="Chat" data-testid="chat-dock-bar" data-fos-chat-bar="" className="max-md:hidden">
      <Ask
        label="Message the team"
        value={text}
        onValueChange={setText}
        onSubmit={(v) => void send(v)}
        busy={busy}
        error={error}
        placeholder="Message the team, @agent to pick one"
        disabled={!model.configured}
        disabledReason={model.configured ? undefined : 'Agent chat needs a model key.'}
        actions={
          notSetUp ? (
            <span className="flex items-center gap-2" data-testid="chat-not-configured">
              <Badge variant="outline">Not set up</Badge>
              <span className="hidden text-cap text-g-muted lg:inline">Agent chat needs a model key.</span>
              <SetupLink slug="llm" />
            </span>
          ) : null
        }
        suggestions={model.configured ? <QuickActions actions={quick} onPick={(p) => void send(p)} /> : undefined}
      />
    </Dock>
  );
}

/**
 * The expanded dock (§3.1): a docked, non-modal panel on the right, beside
 * the page. Header: the thread picker (Team or a direct thread), the memory
 * indicator and the width menu; body: the thread view. Cmd J toggles it,
 * Escape closes it.
 */
export function ChatDockPanel() {
  const { open, setOpen } = useChatDock();
  // The width this browser picked, else the per-user setting, else the cookie mirror.
  const [picked, setWidth] = React.useState<number | null>(null);
  const [mirror] = React.useState(readDockWidth);
  const [threadId, setThreadId] = useDockThread();
  const threads = useQuery({ ...threadsQuery, enabled: open });
  const ctx = useQuery({ ...threadContextQuery, enabled: open });
  const team = threads.data?.find((t) => t.kind === 'team');
  const current = threads.data?.find((t) => t.id === threadId) ?? team;
  const memory = memoryLabel(ctx.data, current?.memory_enabled);
  const items = orderThreads(threads.data ?? []).map((t) => ({ value: t.id, label: t.kind === 'team' ? 'Team' : (t.agent?.name ?? t.title ?? 'Direct chat'), agent: t.kind === 'team' ? null : (t.agent ?? null) }));
  const look = useAvatarAgents(open);
  const stored = useQuery({ ...dockQuery, enabled: open });
  const saveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const width = picked ?? (stored.data?.stored ? clampWidth(stored.data.width) : mirror);
  React.useEffect(() => {
    // Keep the cookie mirror on the per-user setting for the next first paint.
    if (stored.data?.stored && stored.data.width !== readDockWidth()) writeDockWidth(stored.data.width);
  }, [stored.data]);
  React.useEffect(() => () => (saveTimer.current ? clearTimeout(saveTimer.current) : undefined), []);
  const changeWidth = (px: number) => {
    const w = clampWidth(px);
    setWidth(w);
    writeDockWidth(w);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void saveDockWidth(w).catch(() => {
        /* the cookie keeps it on this browser; the next change retries */
      });
    }, 400);
  };
  return (
    <SheetPanel
      open={open}
      onOpenChange={setOpen}
      size={width}
      resizable
      minSize={300}
      maxSize={760}
      onSizeChange={changeWidth}
      closeLabel="Close the chat dock"
      aria-label="Chat dock"
      data-testid="chat-dock"
      data-width={width}
      className="top-14 h-[calc(100dvh-3.5rem)]"
      title={
        <span className="flex min-w-0 items-center gap-2">
          {items.length > 1 ? (
            <Select items={items} value={current?.id ?? ''} onValueChange={(v) => setThreadId(v === team?.id ? null : String(v))}>
              <SelectTrigger size="sm" aria-label="Thread" data-testid="thread-picker">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {items.map((it) => (
                  <SelectItem key={it.value} value={it.value} data-agent-id={it.agent?.id}>
                    <span className="flex items-center gap-2">
                      {it.agent ? <AgentAvatar agent={look(it.agent)} size="xs" decorative /> : null}
                      {it.label}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="truncate">Team</span>
          )}
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" data-testid="memory-indicator" />}>
              <Badge size="xs" tone={memory.tone} variant={memory.tone === 'neutral' ? 'outline' : 'default'}>
                <Brain className="size-3" /> {memory.label}
              </Badge>
            </TooltipTrigger>
            <TooltipContent>{memory.setup ? 'Chats are saved to the brain once OptimalEngine is set up.' : 'Chats are saved to the brain.'}</TooltipContent>
          </Tooltip>
          {memory.setup && open ? <SetupLink slug="optimalengine" /> : null}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Dock width" data-testid="dock-width" />}>
              <Columns3 />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Width</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={String(width)} onValueChange={(v) => changeWidth(Number(v))}>
                  {DOCK_WIDTHS.map((w) => (
                    <DropdownMenuRadioItem key={w} value={String(w)}>
                      {w} px
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      }
    >
      {open ? current ? <AgentThread key={current.id} threadId={current.id} autoFocus /> : <AgentThread autoFocus /> : null}
    </SheetPanel>
  );
}
