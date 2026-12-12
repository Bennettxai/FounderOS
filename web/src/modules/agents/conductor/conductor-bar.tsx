import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation } from '@tanstack/react-router';
import { ChevronDown, ChevronUp, Square } from 'lucide-react';
import { Ask } from '@/components/ui/ask';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Message as MessageRow, MessageContent } from '@/components/ui/message';
import { Skeleton } from '@/components/ui/skeleton';
import { cancelRun, postMessage, threadContextQuery, type Message, type Thread } from '../api';
import { screenBody, useCurrentScreenContext } from '../screen-context';
import { ModelNotSetUp, ThreadView, modelLabel } from '../thread-view';
import { useThread } from '../use-thread';
import { useConductorThread } from './thread';

/**
 * The conductor bar's contents (2.2 A §1 point 1, A-01): what A puts inside
 * the frame C draws at the bottom of Work (C §3.1, C-66). P1 is the basic
 * chat: a composer, Send, the Conductor's reply streaming in above it, Stop,
 * and Expand, which shows the whole thread in M05's thread view (CR54). One
 * private conductor thread per user per space. Ask only: modes, model and
 * effort, attachments, the queue, the context meter and the cost are P3
 * (A-02 to A-08).
 *
 * C mounts `<ConductorBar spaceId />` in its frame and calls
 * `focusConductorComposer()` on `/` (C §3.6). Only one composer is ever on
 * screen: collapsed, the bar's own; expanded, the thread view's.
 */
export type ConductorBarProps = {
  /** The space on screen; null while C hasn't resolved one (nothing is opened). */
  spaceId: string | null;
  className?: string;
};

const BAR_ATTR = 'data-conductor-bar';

/**
 * Focuses the conductor composer (C-66's `/`). Returns false when no bar is
 * mounted or its composer is disabled (no model set up).
 */
export function focusConductorComposer(doc: Document = document): boolean {
  const el = doc.querySelector<HTMLTextAreaElement>(`[${BAR_ATTR}] textarea[data-slot="ask-input"]`);
  if (!el || el.disabled) return false;
  el.focus();
  return true;
}

export function ConductorBar({ spaceId, className }: ConductorBarProps) {
  const c = useConductorThread(spaceId);
  const [expanded, setExpanded] = React.useState(false);
  const attrs = { [BAR_ATTR]: '', 'data-testid': 'conductor-bar', 'data-expanded': expanded ? 'true' : 'false' };

  if (!spaceId || c.isPending) {
    return (
      <div {...attrs} className={['flex w-full flex-col gap-2 p-2', className].filter(Boolean).join(' ')} data-state="loading">
        <Skeleton lines={1} />
      </div>
    );
  }
  if (c.error || c.missing || !c.thread) {
    return (
      <div {...attrs} className={['flex w-full flex-col gap-2 p-2', className].filter(Boolean).join(' ')} data-state="error">
        <ErrorLine
          action={
            c.missing ? undefined : (
              <Button size="sm" variant="ghost" onClick={c.retry}>
                Retry
              </Button>
            )
          }
        >
          {c.missing ? "This workspace has no Conductor." : c.error instanceof Error ? c.error.message : 'The Conductor could not be reached.'}
        </ErrorLine>
      </div>
    );
  }
  const thread = c.thread;
  return (
    <div {...attrs} className={['flex w-full min-w-0 flex-col', className].filter(Boolean).join(' ')} data-state="ready" data-thread={thread.id}>
      {expanded ? (
        <div className="flex h-[min(60vh,560px)] min-h-0 flex-col" data-testid="conductor-thread">
          <div className="flex items-center justify-end px-2 pt-1">
            <Button size="sm" variant="ghost" aria-label="Collapse the conductor thread" onClick={() => setExpanded(false)}>
              <ChevronDown /> Collapse
            </Button>
          </div>
          <ThreadView thread={thread} className="min-h-0 flex-1" autoFocus />
        </div>
      ) : (
        <CompactBar thread={thread} onExpand={() => setExpanded(true)} />
      )}
    </div>
  );
}

/** The last thing the Conductor said, or is saying: a live run first, then the newest assistant message. */
function latestReply(messages: Message[]): Message | null {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === 'assistant') return messages[i]!;
  return null;
}

function CompactBar({ thread, onExpand }: { thread: Thread; onExpand: () => void }) {
  const location = useLocation();
  const screen = useCurrentScreenContext();
  const ctx = useQuery(threadContextQuery);
  const t = useThread(thread.id);
  const model = modelLabel(ctx.data);
  const [text, setText] = React.useState('');
  const [sendError, setSendError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const live = t.live[0] ?? null;
  const reply = live ? null : latestReply(t.messages);
  const running = t.live.length > 0;

  const send = async (value: string) => {
    const content = value.trim();
    if (!content || sending) return;
    setSendError(null);
    setSending(true);
    setText('');
    try {
      const body = screenBody(screen, { route: location.pathname, title: document.title || location.pathname });
      const out = await postMessage(thread.id, content, body, []);
      t.apply(out.message);
    } catch (e) {
      setText(content);
      setSendError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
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

  return (
    <div className="flex flex-col gap-2 px-2 pb-2 pt-1">
      {live ? (
        <MessageRow from="agent" name="Conductor" data-testid="conductor-reply" data-role="assistant" data-status="streaming" className="max-h-28 overflow-y-auto">
          <MessageContent streaming>{live.text}</MessageContent>
        </MessageRow>
      ) : reply ? (
        <MessageRow from="agent" name="Conductor" data-testid="conductor-reply" data-role="assistant" data-status={reply.status} className="max-h-28 overflow-y-auto">
          {reply.status === 'failed' ? (
            <ErrorLine>{reply.error_message || 'The Conductor could not answer.'}</ErrorLine>
          ) : (
            <MessageContent>{reply.content}</MessageContent>
          )}
        </MessageRow>
      ) : null}
      {!model.configured && ctx.data ? <ModelNotSetUp /> : null}
      <div className="flex items-end gap-1.5">
        <div className="min-w-0 flex-1">
          <Ask
            label="Message the Conductor"
            value={text}
            onValueChange={setText}
            onSubmit={(v) => void send(v)}
            placeholder="Ask the Conductor"
            busy={sending}
            disabled={!model.configured}
            disabledReason={model.configured ? undefined : 'Agent chat needs a model key.'}
            error={sendError}
            maxRows={4}
          />
        </div>
        {running ? (
          <Button size="sm" variant="ghost" onClick={() => void stop()} data-testid="conductor-stop">
            <Square /> Stop
          </Button>
        ) : null}
        <Button size="icon-sm" variant="ghost" aria-label="Expand to the conductor thread" onClick={onExpand} data-testid="conductor-expand">
          <ChevronUp />
        </Button>
      </div>
    </div>
  );
}
