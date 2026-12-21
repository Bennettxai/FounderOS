/**
 * The Agent chat card: the whole conversation (use-chat.ts owns it; the bar at
 * the bottom of the Space drives the same one). Each message is one headless
 * `claude -p` run in the chosen folder, streamed back token by token and
 * rendered as Markdown; follow-ups resume the same conversation. No permission flags: tools that need approval
 * are refused by claude and listed here, with a pointer to TERMINAL where they
 * can be approved.
 *
 * The log follows new text only while the reader is at the bottom. Scroll up
 * and it stays where it is, with a LATEST button to come back.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { cn } from '@/lib/utils';
import { buildPrefs } from './build-prefs';
import type { AppConfig } from '../../shared/channels';
import { founderos } from '../api';
import { tildify } from '../format';
import { ChatTranscript } from './ChatTranscript';
import { isAtBottom } from './scroll-follow';
import type { ChatController } from './use-chat';

/** A link in an answer opens in the default browser; main lets only http, https and mailto through. */
export const openLink = (url: string) => void founderos.openExternal(url);

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The async clipboard refuses when the document is not focused; a selection still copies.
    const scratch = document.createElement('textarea');
    scratch.value = text;
    scratch.readOnly = true;
    scratch.className = 'copy-scratch';
    document.body.appendChild(scratch);
    scratch.select();
    const copied = document.execCommand('copy');
    scratch.remove();
    if (!copied) throw new Error('could not copy');
  }
}

export function ChatPanel({ config, chat, compact = false }: { config: AppConfig; chat: ChatController; compact?: boolean }) {
  const { state, status, indicator, cwd, cwdPath, blocked } = chat;
  const orbit = useStore(buildPrefs, p => p.orbit);
  const [input, setInput] = useState('');
  const logRef = useRef<HTMLDivElement>(null);
  // True while the log is pinned to its end. A ref, because scroll events and
  // layout effects must agree on it within one frame; `away` mirrors it for the button.
  const following = useRef(true);
  const [away, setAway] = useState(false);

  const toBottom = useCallback(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  // New text moves the view only while the reader is already at the bottom.
  useLayoutEffect(() => {
    if (following.current) toBottom();
  }, [state.items, indicator, toBottom]);

  // The log changes height when the window, the input, the card or the tab does.
  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (following.current) toBottom();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [toBottom]);

  function onScroll() {
    const el = logRef.current;
    if (!el) return;
    following.current = isAtBottom(el);
    setAway(!following.current);
  }

  function follow() {
    following.current = true;
    setAway(false);
    toBottom();
  }

  // A message sent from the bar at the bottom of the Space lands here too:
  // your own message is always brought into view.
  let lastUser: number | undefined;
  for (let i = state.items.length - 1; i >= 0 && lastUser === undefined; i--) {
    if (state.items[i]!.kind === 'user') lastUser = state.items[i]!.id;
  }
  useLayoutEffect(() => {
    if (lastUser !== undefined) follow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastUser]);

  function send() {
    const text = input.trim();
    if (!text || state.running || blocked) return;
    setInput('');
    follow(); // your own message is always in view
    chat.send(text);
  }

  const cancel = chat.cancel;

  function reset() {
    follow(); // an emptied log has no "up" to stay at
    chat.reset();
  }

  const choose = chat.choose;

  return (
    <aside className="chat" aria-label="Chat with Claude" data-chat-running={state.running} data-chat-indicator={indicator}>
      {!compact && <div className="chat-head">
        <span className="label">Chat · Claude</span>
        <button type="button" className="btn" onClick={reset} disabled={state.items.length === 0 && !state.running}>
          New chat
        </button>
      </div>}

      <div className="chat-where">
        {compact ? <span className="shrink-0 text-cap">Build chat · Claude</span> : <>
          <span className="eyebrow">In</span>
          <button type="button" className="btn" aria-pressed={cwd === 'repo'} onClick={() => choose('repo')} disabled={state.running}>
            Repo
          </button>
          <button type="button" className="btn" aria-pressed={cwd === 'home'} onClick={() => choose('home')} disabled={state.running}>
            Home
          </button>
        </>}
        <span className="chat-path" title={cwdPath}>
          {tildify(cwdPath, config.home)}
        </span>
      </div>

      <div className="chat-log-wrap">
        <div className="chat-log" ref={logRef} onScroll={onScroll} data-chat-log>
          {state.items.length === 0 && (
            <div className="chat-empty">
              {compact ? 'This chat is shared with Build. Claude runs in the folder above.' : <>
                Each message runs <code>claude -p</code> in the folder above and streams the answer here as it is written. Follow-ups
                continue the same conversation. Tools that need your approval are refused in this mode; open Claude in TERMINAL for
                those.
              </>}
              {config.smoke && (
                <div className="chat-smoke">Smoke run: a message here plays back a recorded answer. claude is not started.</div>
              )}
            </div>
          )}
          <ChatTranscript items={state.items} indicator={indicator} onOpenLink={openLink} onCopy={copyText} />
        </div>
        {away && (
          <button type="button" className="chat-latest" onClick={follow}>
            ↓ Latest
          </button>
        )}
      </div>

      <div className={cn('chat-input', orbit && 'chat-orbit')} data-running={state.running}>
        {blocked && (
          <div className="tone-err chat-blocked">
            {blocked}
            {status && !status.claudePath && (
              <div className="dim">Looked in: {status.searched.map((d) => tildify(d, config.home)).join(', ')}</div>
            )}
          </div>
        )}
        <textarea
          data-chat-input
          value={input}
          rows={compact ? 1 : 3}
          aria-label={compact ? 'Message Conductor' : undefined}
          autoFocus={compact}
          placeholder={compact ? 'Ask it anything.' : 'Ask Claude…'}
          disabled={!!blocked}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="chat-actions">
          <span className="hint">
            {compact ? 'Enter sends' : status?.claudePath ? `${tildify(status.claudePath, config.home)} · Enter sends, Shift+Enter new line` : ''}
          </span>
          {state.running ? (
            <button type="button" className="btn" onClick={cancel} disabled={!state.runId}>
              Cancel
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              data-chat-send
              onClick={() => void send()}
              disabled={!input.trim() || !!blocked}
            >
              Send
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
