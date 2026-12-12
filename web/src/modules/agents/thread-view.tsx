import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from '@tanstack/react-router';
import { Paperclip, Pencil, RotateCcw, Square, Users } from 'lucide-react';
import { Ask } from '@/components/ui/ask';
import { Attachment, AttachmentList } from '@/components/ui/attachment';
import { AgentAvatar, type AvatarAgent } from '@/avatars';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { CodeBlock } from '@/components/ui/code-block';
import { Confirmation, type ConfirmationStatus } from '@/components/ui/confirmation';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Message as MessageRow, MessageActions, MessageContent, MessageMeta } from '@/components/ui/message';
import { MessageScroller } from '@/components/ui/message-scroller';
import { Skeleton } from '@/components/ui/skeleton';
import { Suggestion, Suggestions } from '@/components/ui/suggestion';
import { Task, TaskList } from '@/components/ui/task';
import { Textarea } from '@/components/ui/textarea';
import { Tool, type ToolStatus } from '@/components/ui/tool';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatMoney } from '@/lib/format';
import { useSession } from '@/lib/session';
import { SetupLink } from '@/modules/connections/public';
import {
  agentsQuery,
  approve,
  cancelRun,
  editMessage,
  keys,
  postMessage,
  reject,
  retryMessage,
  threadContextQuery,
  uploadAttachments,
  type ApprovalCard,
  type Message,
  type Thread,
  type ThreadContext,
} from './api';
import { removeComposerRef, takeComposerRefs, useComposerRefs } from './composer-refs';
import { ProseRefsContext, RichText, type ProseRefs } from './prose';
import { screenBody, useCurrentScreenContext } from './screen-context';
import { partsOf, splitCode, threadAvatarInput, type LiveRun, type ToolPart } from './thread-state';
import { useAvatarAgents } from './avatar-edit';
import { approvalRenderer, messageRenderer, toolRenderer } from './tool-renderers';
import { useThread } from './use-thread';
import { CitedReply, ContextMeter, citationSources, registerAgentRenderers } from './parts';

registerAgentRenderers();

/** The model chip's honest label (§3.1): Stub model while the fake is on. */
export function modelLabel(ctx: ThreadContext | undefined): { label: string; tone: 'neutral' | 'ok' | 'warn' | 'err'; configured: boolean } {
  if (!ctx) return { label: 'Checking model', tone: 'neutral', configured: false };
  const m = ctx.model;
  if (m.state === 'not_set_up' || !m.provider) return { label: 'Not set up', tone: 'neutral', configured: false };
  if (m.fake) return { label: 'Stub model', tone: 'warn', configured: true };
  if (m.state === 'error') return { label: 'Model error', tone: 'err', configured: true };
  return { label: m.model ?? m.provider, tone: m.state === 'live' ? 'ok' : 'neutral', configured: true };
}

/** "Agent chat needs a model key." plus the Set up link (§3.1, honesty). */
export function ModelNotSetUp() {
  return (
    <div data-testid="chat-not-configured" className="flex flex-wrap items-center gap-2 px-1 text-cap text-g-muted" data-depends="llm">
      <Badge variant="outline">Not set up</Badge>
      <span>Agent chat needs a model key.</span>
      <SetupLink slug="llm" />
    </div>
  );
}

const TOOL_STATUS: Record<string, { status: ToolStatus; label: string }> = {
  ok: { status: 'done', label: 'Done' },
  error: { status: 'error', label: 'Failed' },
  pending_approval: { status: 'queued', label: 'Pending approval' },
  approved: { status: 'running', label: 'Running' },
  rejected: { status: 'error', label: 'Rejected' },
  expired: { status: 'queued', label: 'Expired' },
  cancelled: { status: 'queued', label: 'Cancelled' },
};

function confirmationStatus(s: string): ConfirmationStatus {
  if (s === 'approved') return 'approved';
  if (s === 'rejected') return 'denied';
  if (s === 'expired' || s === 'cancelled') return 'expired';
  return 'pending';
}

function Prose({ text }: { text: string }) {
  return (
    <>
      {splitCode(text).map((seg, i) =>
        seg.kind === 'code' ? <CodeBlock key={i} code={seg.code} language={seg.language} className="my-2 whitespace-normal" /> : <RichText key={i} text={seg.text} times />,
      )}
    </>
  );
}

const REASON_WORDS: Record<string, string> = {
  mention: 'You named it with @.',
  conductor: 'The Conductor picked it.',
  keyword: 'It matched the message best.',
  fallback: 'No agent fitted, so the Conductor answered.',
  direct: 'Your direct chat.',
};

function RoutedBadge({ name, reason, note }: { name: string; reason: string; note?: string | null }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" data-testid="routed-badge" />}>
        <Badge size="xs" variant="outline">
          Routed to {name}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{note ? `${note}.` : (REASON_WORDS[reason] ?? reason)}</TooltipContent>
    </Tooltip>
  );
}

function ArgsRows({ args }: { args: Record<string, unknown> | undefined }) {
  const entries = Object.entries(args ?? {});
  if (!entries.length) return null;
  return (
    <ItemGroup>
      {entries.map(([k, v]) => (
        <Item key={k} size="sm">
          <ItemContent>
            <ItemTitle>{k}</ItemTitle>
            <ItemDescription className="break-all">{typeof v === 'string' ? v : JSON.stringify(v)}</ItemDescription>
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  );
}

/**
 * An approval card inline (§3.2): a module's own renderer when one is
 * registered for its kind or tool (registerApprovalRenderer), else the
 * default card with the exact payload, estimate and loss.
 */
export function ApprovalRow({ card, onReject, part = null, message, agent }: { card: ApprovalCard; onReject: (card: ApprovalCard) => void; part?: ToolPart | null; message?: Message; agent?: AvatarAgent | null }) {
  const qc = useQueryClient();
  const Custom = approvalRenderer(card, part?.tool);
  if (Custom && message) {
    return (
      <div data-testid="approval-card" data-renderer="module" className="flex flex-col gap-2">
        {React.createElement(Custom, {
          card,
          part,
          message,
          onApprove: async () => {
            await approve(card.id);
            void qc.invalidateQueries({ queryKey: ['threads'] });
          },
          onReject: () => onReject(card),
        })}
      </div>
    );
  }
  return <DefaultApproval card={card} onReject={onReject} agent={agent ?? null} />;
}

function DefaultApproval({ card, onReject, agent }: { card: ApprovalCard; onReject: (card: ApprovalCard) => void; agent: AvatarAgent | null }) {
  const qc = useQueryClient();
  const args = (card.payload?.args ?? {}) as Record<string, unknown>;
  const cost = card.estimate_cents != null ? formatMoney(card.estimate_cents / 100, 'USD', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : card.class === 'spend' ? 'Cost not given' : null;
  return (
    <div data-testid="approval-card" className="flex flex-col gap-2">
      {agent ? (
        <span className="flex items-center gap-1.5 text-faint text-g-muted" data-testid="approval-requested-by" data-agent-id={agent.id}>
          Requested by
          <AgentAvatar agent={agent} size="xs" state={card.status === 'pending' ? 'waiting' : 'idle'} />
        </span>
      ) : null}
      <Confirmation
        title={card.summary}
        cost={cost}
        status={confirmationStatus(card.status)}
        description={
          <span className="flex flex-col gap-1">
            <span>
              {card.kind} · {card.class}
            </span>
            {card.statement ? <span data-testid="approval-statement">{card.statement}</span> : null}
          </span>
        }
        approveLabel="Approve"
        denyLabel="Reject"
        outcome={{ denied: card.reason ? `Rejected: ${card.reason}` : 'Rejected', expired: card.status === 'cancelled' ? 'Cancelled' : 'Expired: nothing was done' }}
        onApprove={async () => {
          await approve(card.id);
          void qc.invalidateQueries({ queryKey: ['threads'] });
        }}
        onDeny={() => onReject(card)}
      />
      <ArgsRows args={args} />
    </div>
  );
}

function ToolRow({ m, part, onReject, agent }: { m: Message; part: ToolPart; onReject: (card: ApprovalCard) => void; agent: AvatarAgent | null }) {
  const { approval } = partsOf(m);
  const Custom = toolRenderer(part.tool);
  const st = TOOL_STATUS[part.status] ?? { status: 'queued' as ToolStatus, label: part.status };
  return (
    <div className="flex flex-col gap-2" data-testid="tool-row" data-tool={part.tool} data-status={part.status}>
      {Custom && part.status === 'ok' ? (
        React.createElement(Custom, { part, message: m })
      ) : (
        <Tool
          name={part.tool}
          status={st.status}
          statusLabels={{ [st.status]: st.label }}
          summary={part.summary || part.args_summary}
          input={part.args && Object.keys(part.args).length ? <ArgsRows args={part.args} /> : undefined}
          output={
            part.links?.length ? (
              <span className="flex flex-col gap-1">
                {part.links.map((l) => (
                  <a key={l.href} href={l.href}>
                    {l.label}
                  </a>
                ))}
              </span>
            ) : undefined
          }
        />
      )}
      {approval ? <ApprovalRow card={approval} onReject={onReject} part={part} message={m} agent={agent} /> : null}
    </div>
  );
}

type Local = { id: string; content: string; error?: string };

/** Chat attachments (§5.3): at most 5 files of 10 MB, these types. */
const MAX_FILES = 5;
const ATTACH_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.pdf,.txt,.md,.csv';
type PendingFile = { id: string; name: string; size: number; kind: 'file' | 'image'; key: string | null; error: string | undefined };

function fileKind(mime: string): 'file' | 'image' {
  return mime.startsWith('image/') ? 'image' : 'file';
}

export type ThreadViewProps = {
  thread: Thread;
  /** Shown left of the header actions (the dock's thread picker sits above instead). */
  title?: React.ReactNode;
  className?: string;
  autoFocus?: boolean;
  /** How the module's prose links back (fos-ref chips, timestamp chips); absent, prose stays plain. */
  refs?: ProseRefs;
};

/**
 * The thread view (M05 §3.2, U02): the library chat parts (message-scroller,
 * message, tool, confirmation, task, code-block, ask, suggestion) composed the
 * way the agent-chat block lays them out, plus what the block can't take: a
 * disabled composer with Set up, pending-approval labels, Stop, Retry, edit.
 */
export function ThreadView({ thread, title, className, autoFocus, refs }: ThreadViewProps) {
  const qc = useQueryClient();
  const location = useLocation();
  const session = useSession();
  const me = session.data?.user.id ?? null;
  const ctx = useQuery(threadContextQuery);
  const agents = useQuery(agentsQuery);
  const t = useThread(thread.id);
  const screen = useCurrentScreenContext();
  const [text, setText] = React.useState('');
  const [editing, setEditing] = React.useState<Message | null>(null);
  const [locals, setLocals] = React.useState<Local[]>([]);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [rejecting, setRejecting] = React.useState<ApprovalCard | null>(null);
  const [files, setFiles] = React.useState<PendingFile[]>([]);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const model = modelLabel(ctx.data);
  const lookUp = useAvatarAgents();
  // A built-in's fixed default (Studio, the Conductor) comes from the thread's agent ref when the roster isn't loaded.
  const look = (ref: { id: string; name?: string | null; builtin_key?: string | null }) => lookUp({ ...ref, builtin_key: ref.builtin_key ?? (thread.agent?.id === ref.id ? thread.agent.builtin_key : null) });
  const nameOf = (id: string | null | undefined) => (id ? (agents.data?.find((a) => a.id === id)?.name ?? (thread.agent?.id === id ? thread.agent.name : 'Agent')) : 'Agent');
  const agentName = thread.kind === 'team' ? 'Team' : (thread.agent?.name ?? 'Agent');
  const placeholder = thread.kind === 'team' ? 'Message the team, @agent to pick one, /dispatch to hand off' : `Message ${agentName}`;
  const lastUser = [...t.messages].reverse().find((m) => m.role === 'user');
  const myLive = t.live.length > 0;
  const chips = useComposerRefs(thread.id);

  const send = async (value: string) => {
    let content = value.trim();
    if (!content) return;
    setSendError(null);
    setText('');
    if (editing) {
      const target = editing;
      setEditing(null);
      try {
        const out = await editMessage(thread.id, target.id, content);
        t.apply(out.message);
        void qc.invalidateQueries({ queryKey: keys.messages(thread.id) });
      } catch (e) {
        setSendError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    // The composer's ref chips lead the message as their fos-ref links.
    const lead = takeComposerRefs(thread.id);
    if (lead) content = `${lead} ${content}`;
    const local: Local = { id: `local-${Date.now()}`, content };
    const storageKeys = files.filter((f) => f.key).map((f) => f.key!);
    setFiles([]);
    setLocals((l) => [...l, local]);
    try {
      const body = screenBody(screen, { route: location.pathname, title: document.title || location.pathname });
      const out = await postMessage(thread.id, content, body, storageKeys);
      t.apply(out.message);
      setLocals((l) => l.filter((x) => x.id !== local.id));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setLocals((l) => l.map((x) => (x.id === local.id ? { ...x, error: msg } : x)));
    }
  };

  const attach = async (list: FileList | null) => {
    const picked = Array.from(list ?? []).slice(0, Math.max(0, MAX_FILES - files.length));
    if (!picked.length) return;
    const pending = picked.map((f) => ({ id: `${f.name}-${f.size}-${Math.random()}`, name: f.name, size: f.size, kind: fileKind(f.type), key: null as string | null, error: undefined as string | undefined }));
    setFiles((cur) => [...cur, ...pending]);
    try {
      const up = await uploadAttachments(picked);
      setFiles((cur) => cur.map((f) => {
        const i = pending.findIndex((p) => p.id === f.id);
        return i >= 0 && up[i] ? { ...f, key: up[i]!.storage_key } : f;
      }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setFiles((cur) => cur.map((f) => (pending.some((p) => p.id === f.id) ? { ...f, error: msg } : f)));
    }
  };

  const stop = async () => {
    for (const r of t.live) {
      try {
        await cancelRun(thread.id, r.runId);
      } catch (e) {
        setSendError(e instanceof Error ? e.message : String(e));
      }
    }
  };

  const retryFor = (failed: Message) => {
    const before = t.messages.filter((m) => m.role === 'user' && m.seq < failed.seq && m.author_user_id === me);
    return before[before.length - 1];
  };

  const items: React.ReactNode[] = [];
  for (const m of t.messages) {
    if (m.role === 'user') {
      const mine = m.author_user_id === me;
      const canEdit = mine && lastUser?.id === m.id && !myLive;
      items.push(
        <MessageRow key={m.id} from="user" data-testid="message" data-role="user">
          <MessageContent>
            <RichText text={m.content} />
          </MessageContent>
          <SentAttachments m={m} />
          {m.edited_at ? <MessageMeta>Edited</MessageMeta> : null}
          {canEdit ? (
            <MessageActions>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Edit your last message"
                onClick={() => {
                  setEditing(m);
                  setText(m.content);
                }}
              >
                <Pencil />
              </Button>
            </MessageActions>
          ) : null}
        </MessageRow>,
      );
      continue;
    }
    if (m.role === 'assistant') {
      const retry = m.status === 'failed' || m.status === 'cancelled' ? retryFor(m) : undefined;
      const sources = m.content ? citationSources(t.messages, m) : [];
      items.push(
        <MessageRow
          key={m.id}
          from="agent"
          name={nameOf(m.agent_id)}
          avatar={m.agent_id ? <AgentAvatar agent={look({ id: m.agent_id, name: nameOf(m.agent_id) })} size="sm" decorative /> : undefined}
          data-agent-id={m.agent_id ?? undefined}
          data-testid="message"
          data-role="assistant"
          data-status={m.status}
        >
          {thread.kind === 'team' && m.route_reason ? <RoutedBadge name={nameOf(m.routed_agent_id)} reason={m.route_reason} note={m.route_note} /> : null}
          {m.content && sources.length ? (
            <MessageContent>
              <CitedReply text={m.content} sources={sources} />
            </MessageContent>
          ) : m.content ? (
            <MessageContent>
              <Prose text={m.content} />
            </MessageContent>
          ) : null}
          {m.status === 'failed' ? (
            <ErrorLine
              data-testid="reply-error"
              action={
                retry ? (
                  <Button size="sm" variant="ghost" onClick={() => void retryMessage(thread.id, retry.id).then(() => qc.invalidateQueries({ queryKey: keys.messages(thread.id) }))}>
                    <RotateCcw /> Retry
                  </Button>
                ) : null
              }
            >
              {m.error_message ?? 'The reply failed.'}
            </ErrorLine>
          ) : null}
          {m.status === 'cancelled' ? <MessageMeta>Stopped</MessageMeta> : null}
        </MessageRow>,
      );
      continue;
    }
    if (m.role === 'tool') {
      const { tool } = partsOf(m);
      if (tool) items.push(<ToolRow key={m.id} m={m} part={tool} onReject={setRejecting} agent={m.agent_id ? look({ id: m.agent_id, name: nameOf(m.agent_id) }) : null} />);
      continue;
    }
    // A module's notice or receipt goes to its tool's renderer (R4).
    const rendered = messageRenderer(m);
    if (rendered) {
      items.push(
        <div
          key={m.id}
          data-testid={m.role === 'receipt' ? 'receipt' : 'rendered-message'}
          data-rendered="module"
          data-role={m.role}
          data-tool={rendered.part.tool}
          className="flex flex-col gap-2"
        >
          {React.createElement(rendered.Component, { part: rendered.part, message: m, receipt: rendered.receipt })}
        </div>,
      );
      continue;
    }
    if (m.role === 'receipt') {
      const { receipt } = partsOf(m);
      const href = receipt && typeof receipt.href === 'string' ? receipt.href : null;
      items.push(
        <TaskList key={m.id} data-testid="receipt">
          <Task status={receipt && receipt.ok === false ? 'error' : 'done'} title={m.content} detail={href ? <a href={href}>Open</a> : undefined} />
        </TaskList>,
      );
      continue;
    }
    items.push(
      <MessageRow key={m.id} from="system" data-testid="message" data-role="system">
        {m.content}
      </MessageRow>,
    );
  }
  for (const r of t.live) items.push(<LiveReply key={r.runId} run={r} name={nameOf(r.agentId)} team={thread.kind === 'team'} agent={r.agentId ? look({ id: r.agentId, name: nameOf(r.agentId) }) : null} />);
  for (const l of locals)
    items.push(
      <MessageRow key={l.id} from="user" data-testid="message" data-role="user" data-pending>
        <MessageContent>{l.content}</MessageContent>
        {l.error ? (
          <ErrorLine
            action={
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setLocals((all) => all.filter((x) => x.id !== l.id));
                  void send(l.content);
                }}
              >
                <RotateCcw /> Try again
              </Button>
            }
          >
            {l.error}
          </ErrorLine>
        ) : (
          <MessageMeta>Sending</MessageMeta>
        )}
      </MessageRow>,
    );

  const errorRuns = Object.entries(t.state.errors).filter(([runId]) => !t.messages.some((m) => m.run_id === runId));

  return (
    <ProseRefsContext.Provider value={refs ?? null}>
    <section data-slot="agent-thread" data-testid="agent-thread" data-thread={thread.id} aria-label={`Chat: ${agentName}`} className={['flex h-full min-h-0 flex-col', className].filter(Boolean).join(' ')}>
      <header className="flex items-center gap-3 px-4 py-3 shadow-[inset_0_-1px_0_var(--g-line)]">
        {thread.kind === 'team' || !thread.agent ? (
          <Avatar size="sm">
            <AvatarFallback>
              <Users className="size-3.5" />
            </AvatarFallback>
          </Avatar>
        ) : (
          <span data-agent-id={thread.agent.id} data-testid="thread-avatar" className="inline-flex">
            <AgentAvatar
              agent={look(thread.agent)}
              size="sm"
              derive={{ status: model.configured ? agents.data?.find((a) => a.id === thread.agent!.id)?.status : 'needs_setup', ...threadAvatarInput(t.state, thread.agent.id) }}
              showStatus
              decorative
            />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px] font-medium text-g-ink">{title ?? agentName}</span>
          <span className="flex items-center gap-1.5 truncate text-faint text-g-muted">
            <Badge size="xs" tone={model.tone} variant={model.configured ? 'default' : 'outline'} data-testid="model-chip">
              {model.label}
            </Badge>
            {model.configured && !ctx.data?.model.fake ? <ContextMeter usage={t.state.usage} fallbackModel={t.state.model ?? ctx.data?.model.model} /> : null}
          </span>
        </div>
        {myLive ? (
          <Button size="sm" variant="ghost" onClick={() => void stop()} data-testid="stop">
            <Square /> Stop
          </Button>
        ) : null}
      </header>
      {t.isPending ? (
        <div className="flex flex-col gap-3 p-4" data-testid="thread-loading">
          <Skeleton lines={3} />
        </div>
      ) : t.error ? (
        <div className="p-4">
          <ErrorLine
            action={
              <Button size="sm" variant="ghost" onClick={() => void t.refetch()}>
                Retry
              </Button>
            }
          >
            {t.error instanceof Error ? t.error.message : 'The messages could not be loaded.'}
          </ErrorLine>
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-4">
          <Empty inline data-testid="thread-empty">
            <EmptyHeader>
              <EmptyMedia>
                <Users />
              </EmptyMedia>
              <EmptyTitle>No messages yet</EmptyTitle>
              <EmptyDescription>
                {thread.kind === 'team' ? 'Ask the team. Start with @agent to pick who answers; the Conductor routes the rest.' : `Ask ${agentName} anything.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <MessageScroller label={`Conversation: ${agentName}`}>{items}</MessageScroller>
      )}
      {/* Room for the composer's shadows inside the clipping dock panel and chat card (W03-16): its drop reaches
          18 px below, and its focus glow (0 0 22px -6px) 16 px to the sides. */}
      <div className="flex flex-col gap-2 px-4 pb-5 pt-3">
        {errorRuns.map(([runId, e]) => (
          <ErrorLine key={runId} live>
            {e.message || e.code}
          </ErrorLine>
        ))}
        {!model.configured && ctx.data ? <ModelNotSetUp /> : null}
        {editing ? (
          <div className="flex items-center gap-2 px-1 text-cap text-g-muted">
            <span>Editing your last message.</span>
            <Button
              size="sm"
              variant="link"
              onClick={() => {
                setEditing(null);
                setText('');
              }}
            >
              Cancel
            </Button>
          </div>
        ) : null}
        {/* Backspace at the very start of the text takes the last ref chip, whole. */}
        <div
          className="contents"
          onKeyDownCapture={(e) => {
            const el = e.target as HTMLTextAreaElement;
            if (e.key !== 'Backspace' || editing || !chips.length || el.dataset?.slot !== 'ask-input' || el.selectionStart !== 0 || el.selectionEnd !== 0) return;
            e.preventDefault();
            removeComposerRef(thread.id, chips.length - 1);
          }}
        >
        <Ask
          label={`Message ${agentName}`}
          value={text}
          onValueChange={setText}
          onSubmit={(v) => void send(v)}
          placeholder={placeholder}
          disabled={!model.configured}
          disabledReason={model.configured ? undefined : 'Agent chat needs a model key.'}
          error={sendError}
          autoFocus={autoFocus}
          sendLabel={editing ? 'Save and send' : 'Send'}
          attachments={
            files.length || (chips.length && !editing) ? (
              <>
                {chips.length && !editing ? (
                  <span className="flex flex-wrap items-center gap-1.5" data-testid="composer-chips">
                    {chips.map((c, i) => (
                      <Chip key={`${c.kind}:${c.id}:${c.version ?? ''}`} size="compact" onRemove={() => removeComposerRef(thread.id, i)} removeLabel={`Remove ${c.label}`} data-testid="composer-chip" data-ref={`${c.kind}:${c.id}`}>
                        {c.label}
                      </Chip>
                    ))}
                  </span>
                ) : null}
                {files.length ? (
                  <AttachmentList data-testid="composer-attachments">
                    {files.map((f) => (
                      <Attachment key={f.id} name={f.name} size={f.size} kind={f.kind} progress={f.key || f.error ? null : 50} error={f.error} onRemove={() => setFiles((cur) => cur.filter((x) => x.id !== f.id))} removeLabel={`Remove ${f.name}`} />
                    ))}
                  </AttachmentList>
                ) : null}
              </>
            ) : undefined
          }
          actions={
            editing || !model.configured ? undefined : (
              <>
                <input ref={fileInput} type="file" multiple hidden accept={ATTACH_ACCEPT} data-testid="attach-input" onChange={(e) => {
                  void attach(e.target.files);
                  e.target.value = '';
                }} />
                <Button size="icon-sm" variant="ghost" aria-label="Attach files" disabled={files.length >= MAX_FILES} disabledReason={files.length >= MAX_FILES ? `At most ${MAX_FILES} files` : undefined} onClick={() => fileInput.current?.click()}>
                  <Paperclip />
                </Button>
              </>
            )
          }
        />
        </div>
      </div>
      <RejectDialog key={rejecting?.id ?? 'none'} card={rejecting} onClose={() => setRejecting(null)} onDone={() => void qc.invalidateQueries({ queryKey: ['threads'] })} />
    </section>
    </ProseRefsContext.Provider>
  );
}

function SentAttachments({ m }: { m: Message }) {
  const list = (m.parts as { type?: string; name?: string; bytes?: number; mime?: string; storage_key?: string }[]).filter((p) => p.type === 'attachment');
  if (!list.length) return null;
  return (
    <AttachmentList data-testid="message-attachments">
      {list.map((p) => (
        <Attachment key={p.storage_key ?? p.name} name={p.name ?? 'file'} size={p.bytes} kind={fileKind(p.mime ?? '')} />
      ))}
    </AttachmentList>
  );
}

function LiveReply({ run, name, team, agent }: { run: LiveRun; name: string; team: boolean; agent: AvatarAgent | null }) {
  return (
    <>
      {run.calling ? <Tool name={run.calling.tool} status="running" summary={run.calling.args_summary} /> : null}
      <MessageRow
        from="agent"
        name={run.routed?.name ?? name}
        avatar={agent ? <AgentAvatar agent={agent} size="sm" state={run.calling ? 'working' : 'talking'} decorative /> : undefined}
        data-agent-id={agent?.id}
        data-testid="message"
        data-role="assistant"
        data-status="streaming"
      >
        {team && run.routed ? <RoutedBadge name={run.routed.name} reason={run.routed.reason} note={run.routed.note} /> : null}
        <MessageContent streaming>{run.text}</MessageContent>
      </MessageRow>
    </>
  );
}

/** Reject needs a reason (§3.2): the button stays disabled until one is typed. */
function RejectDialog({ card, onClose, onDone }: { card: ApprovalCard | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submit = async () => {
    if (!card || !reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await reject(card.id, reason.trim());
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!card} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Reject this call</DialogTitle>
          <DialogDescription>{card?.summary}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel required>Why are you rejecting it?</FieldLabel>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="The agent reads this." autosize />
          </Field>
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" busy={busy} disabled={!reason.trim()} disabledReason={reason.trim() ? undefined : 'Say why first'} onClick={() => void submit()}>
            Reject
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Up to 4 quick actions as suggestion chips. */
export function QuickActions({ actions, onPick }: { actions: { label: string; prompt: string }[]; onPick: (prompt: string) => void }) {
  if (!actions.length) return null;
  return (
    <Suggestions onSelect={onPick} label="Quick actions">
      {actions.slice(0, 4).map((a) => (
        <Suggestion key={a.label} value={a.prompt}>
          {a.label}
        </Suggestion>
      ))}
    </Suggestions>
  );
}
