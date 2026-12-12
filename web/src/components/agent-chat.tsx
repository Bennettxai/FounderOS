'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Paperclip } from 'lucide-react';
import { Message, MessageContent } from '@/components/ui/message';
import { MessageScroller } from '@/components/ui/message-scroller';
import { Tool, type ToolStatus } from '@/components/ui/tool';
import { Task, TaskList, type TaskStatus } from '@/components/ui/task';
import { Confirmation, type ConfirmationStatus } from '@/components/ui/confirmation';
import { Suggestion, Suggestions } from '@/components/ui/suggestion';
import { Attachment, AttachmentList } from '@/components/ui/attachment';
import { Ask } from '@/components/ui/ask';
import { Avatar, AvatarFallback, AvatarStatus } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

/**
 * Agent chat block (SPEC §14.4): the Studio chat agent's panel. Fits a full
 * page or a SheetPanel. Items are a typed union; nothing is invented here.
 */
export type ChatItem =
  | { kind: 'message'; id: string; from: 'user' | 'assistant' | 'agent' | 'system'; content: React.ReactNode; time?: string; streaming?: boolean; name?: string }
  | { kind: 'tool'; id: string; name: string; status: ToolStatus; summary?: React.ReactNode; duration?: string; input?: React.ReactNode; output?: React.ReactNode }
  | { kind: 'tasks'; id: string; title?: React.ReactNode; tasks: { id: string; status: TaskStatus; title: React.ReactNode; detail?: React.ReactNode }[] }
  | { kind: 'confirmation'; id: string; title: React.ReactNode; description?: React.ReactNode; cost?: React.ReactNode | null; status: ConfirmationStatus };

export type AgentStatus = { label: string; tone: 'neutral' | 'accent' | 'ok' | 'warn' | 'err'; live?: boolean };

export type AgentChatProps = {
  /** `avatar`: a node (an animated face) drawn inside the kit's avatar frame in place of the initials, at its size and ring. */
  agent: { name: string; initials: string; status: AgentStatus; computer?: React.ReactNode; avatar?: React.ReactNode };
  items: ChatItem[];
  /** Reject (throw) to give the draft back and show the error. */
  onSend: (text: string, files: File[]) => void | Promise<void>;
  onApprove?: (id: string) => void | Promise<unknown>;
  onDeny?: (id: string) => void | Promise<unknown>;
  suggestions?: string[];
  busy?: boolean;
  error?: string | null;
  placeholder?: string;
  /** Header actions (expand, close). */
  actions?: React.ReactNode;
  className?: string;
};

export function AgentChat({ agent, items, onSend, onApprove, onDeny, suggestions, busy, error, placeholder = 'Ask the agent…', actions, className }: AgentChatProps) {
  const [text, setText] = React.useState('');
  const [files, setFiles] = React.useState<File[]>([]);
  const fileInput = React.useRef<HTMLInputElement | null>(null);
  const tone = agent.status.tone;
  const [sendError, setSendError] = React.useState<string | null>(null);
  const send = async (value: string) => {
    const t = value.trim();
    if (!t) return;
    setText('');
    const f = files;
    setFiles([]);
    setSendError(null);
    try {
      await onSend(t, f);
    } catch (err) {
      // give the draft back (unless a new one was started) and say why
      setText((cur) => cur || value);
      setFiles((cur) => (cur.length ? cur : f));
      setSendError(err instanceof Error && err.message ? err.message : 'Couldn’t send. Try again.');
    }
  };
  return (
    <section data-slot="agent-chat" aria-label={`Chat with ${agent.name}`} className={['flex h-full min-h-0 flex-col', className].filter(Boolean).join(' ')}>
      <header className="flex items-center gap-3 px-4 py-3 shadow-[inset_0_-1px_0_var(--g-line)]">
        <Avatar size="sm">
          {agent.avatar ? (
            <span data-slot="avatar-node" className="flex size-full items-center justify-center overflow-hidden rounded-[inherit]">
              {agent.avatar}
            </span>
          ) : (
            <AvatarFallback>{agent.initials}</AvatarFallback>
          )}
          <AvatarStatus tone={tone === 'neutral' ? 'idle' : tone === 'accent' ? 'accent' : tone} live={agent.status.live} label={agent.status.label} />
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px] font-medium text-g-ink">{agent.name}</span>
          <span className="flex items-center gap-1.5 truncate text-faint text-g-muted">
            <Badge size="xs" tone={tone} live={agent.status.live}>
              {agent.status.label}
            </Badge>
            {agent.computer}
          </span>
        </div>
        {actions}
      </header>
      <MessageScroller label={`Conversation with ${agent.name}`}>
        {items.map((it) => {
          if (it.kind === 'message')
            return (
              <Message key={it.id} from={it.from} name={it.from !== 'user' ? (it.name ?? agent.name) : undefined} time={it.time}>
                {it.from === 'system' ? it.content : <MessageContent streaming={it.streaming}>{it.content}</MessageContent>}
              </Message>
            );
          if (it.kind === 'tool') return <Tool key={it.id} name={it.name} status={it.status} summary={it.summary} duration={it.duration} input={it.input} output={it.output} />;
          if (it.kind === 'tasks')
            return (
              <TaskList key={it.id} title={it.title} done={it.tasks.filter((t) => t.status === 'done').length} total={it.tasks.length}>
                {it.tasks.map((t) => (
                  <Task key={t.id} status={t.status} title={t.title} detail={t.detail} />
                ))}
              </TaskList>
            );
          return (
            <Confirmation
              key={it.id}
              title={it.title}
              description={it.description}
              cost={it.cost}
              status={it.status}
              onApprove={onApprove ? () => onApprove(it.id) : undefined}
              onDeny={onDeny ? () => onDeny(it.id) : undefined}
            />
          );
        })}
      </MessageScroller>
      <div className="flex flex-col gap-2 p-3">
        {suggestions?.length && !items.some((i) => i.kind === 'message' && i.from === 'user') ? (
          <Suggestions onSelect={(s) => void send(s)}>
            {suggestions.map((s) => (
              <Suggestion key={s}>{s}</Suggestion>
            ))}
          </Suggestions>
        ) : null}
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            setFiles((f) => [...f, ...Array.from(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <Ask
          label={`Message ${agent.name}`}
          value={text}
          onValueChange={setText}
          onSubmit={(v) => void send(v)}
          busy={busy}
          error={error ?? sendError}
          placeholder={placeholder}
          attachments={
            files.length ? (
              <AttachmentList>
                {files.map((f, i) => (
                  <Attachment key={`${f.name}-${i}`} name={f.name} size={f.size} kind={f.type.startsWith('image') ? 'image' : f.type.startsWith('video') ? 'video' : f.type.startsWith('audio') ? 'audio' : 'file'} onRemove={() => setFiles((all) => all.filter((_, j) => j !== i))} />
                ))}
              </AttachmentList>
            ) : undefined
          }
          actions={
            <Button variant="ghost" size="icon-sm" aria-label="Attach files" onClick={() => fileInput.current?.click()}>
              <Paperclip />
            </Button>
          }
        />
      </div>
    </section>
  );
}
