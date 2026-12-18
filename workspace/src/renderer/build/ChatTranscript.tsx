/**
 * The chat transcript: what the user typed as plain text, Claude's text as
 * Markdown, one line per tool call, and the sign of a run in progress
 * ("Claude is working…" until its first text or tool line, then a caret where
 * the next text will appear). No state and no IPC of its own, so it renders in
 * plain Node tests; ChatPanel owns the run.
 */
import { memo } from 'react';
import { Markdown } from './Markdown';
import type { ChatItem } from './chat-log';

type Actions = {
  onOpenLink(url: string): void;
  onCopy(text: string): void | Promise<void>;
};

const Caret = () => <span className="caret" aria-hidden="true" />;

export function ChatTranscript({
  items,
  indicator,
  onOpenLink,
  onCopy,
}: Actions & { items: ChatItem[]; indicator: 'idle' | 'working' | 'caret' }) {
  const last = items.at(-1);
  // At the end of the newest text when the transcript ends with text, else on a line of its own.
  const caretIn = indicator === 'caret' && last?.kind === 'assistant' ? last.id : null;
  return (
    <>
      {items.map((item) => (
        <ChatLine key={item.id} item={item} caret={item.id === caretIn} onOpenLink={onOpenLink} onCopy={onCopy} />
      ))}
      {indicator === 'working' && <div className="tone-dim">Claude is working…</div>}
      {indicator === 'caret' && caretIn === null && (
        <div className="chat-caret-line">
          <Caret />
        </div>
      )}
    </>
  );
}

// Items keep their identity until they change, so a token re-renders one line, not the transcript.
const ChatLine = memo(function ChatLine({ item, caret, onOpenLink, onCopy }: Actions & { item: ChatItem; caret: boolean }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="msg msg-user">
          <div className="msg-who">You</div>
          {item.screens?.map(screen => <div key={screen.paneId} className="truncate text-cap text-g-muted">Screen · {screen.label}</div>)}
          <div className="msg-text">{item.text}</div>
        </div>
      );
    case 'assistant':
      return (
        <div className="msg msg-assistant" data-streaming={item.streaming ? 'true' : undefined}>
          <div className="msg-who">Claude</div>
          <Markdown text={item.text} streaming={item.streaming} caret={caret} onOpenLink={onOpenLink} onCopy={onCopy} />
        </div>
      );
    case 'tool':
      return (
        <div className="msg-tool" title={item.detail ?? item.name}>
          → <b>{item.name}</b> {item.detail ?? ''}
        </div>
      );
    case 'tool-error':
      return <div className="msg-tool tone-err">✕ {item.text}</div>;
    case 'notice':
      return <div className={`msg-text tone-${item.tone}`}>{item.text}</div>;
    case 'result':
      return (
        <div className="msg-result">
          <div className={item.ok ? 'tone-dim' : 'tone-err'}>
            {item.ok ? 'Done' : 'Failed'} · {item.summary}
          </div>
          {item.denied.length > 0 && (
            <div className="tone-warn">
              Refused, needs your approval: {item.denied.join(', ')}. Run Claude in TERMINAL to approve tools.
            </div>
          )}
        </div>
      );
  }
});
