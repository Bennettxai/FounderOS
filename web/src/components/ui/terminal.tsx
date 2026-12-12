'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Copy, Check, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export type TerminalLine = { id?: string | number; kind: 'input' | 'stdout' | 'stderr' | 'system'; text: string };
export type TerminalStatus = 'connecting' | 'connected' | 'closed' | 'error';

export type TerminalProps = Omit<React.ComponentProps<'div'>, 'onSubmit'> & {
  lines: readonly TerminalLine[];
  /** Interactive when set: Enter runs the command; Up and Down walk history. */
  onSubmit?: (command: string) => void;
  prompt?: string;
  title?: string;
  status?: TerminalStatus;
  busy?: boolean;
  height?: number | string;
};

export const TERMINAL_STATUS: Record<TerminalStatus, { label: string; dot: string }> = {
  connecting: { label: 'Connecting', dot: 'bg-g-warn glass-breathe' },
  connected: { label: 'Connected', dot: 'bg-g-ok' },
  closed: { label: 'Closed', dot: 'bg-g-muted' },
  error: { label: 'Disconnected', dot: 'bg-g-err' },
};

/**
 * Terminal (SPEC §14.5): a well surface in Geist Mono on the well layer. Output
 * stays pinned to the bottom unless the reader scrolls up. stderr is err ink.
 */
function Terminal({ lines, onSubmit, prompt = '$', title = 'Terminal', status, busy, height = 320, className, ...props }: TerminalProps) {
  const scroller = React.useRef<HTMLDivElement>(null);
  const pinned = React.useRef(true);
  const [draft, setDraft] = React.useState('');
  const [history, setHistory] = React.useState<string[]>([]);
  const [cursor, setCursor] = React.useState<number | null>(null);
  const [copied, setCopied] = React.useState<'idle' | 'ok' | 'blocked'>('idle');
  const copyTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => clearTimeout(copyTimer.current), []);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const copy = async () => {
    const text = lines.map((l) => (l.kind === 'input' ? `${prompt} ${l.text}` : l.text)).join('\n');
    let result: 'ok' | 'blocked' = 'blocked';
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        result = 'ok';
      }
    } catch {
      /* permission denied or insecure context: say so instead of claiming success */
    }
    setCopied(result);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied('idle'), 1200);
  };

  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [lines.length]);

  const live = onSubmit && status !== 'closed' && status !== 'error';
  return (
    <div data-slot="terminal" className={cn('flex w-full flex-col overflow-hidden rounded-nested glass-well bg-[var(--gl-layer-well)]', className)} {...props}>
      <div className="flex items-center gap-2 border-b border-g-line px-3.5 py-2 text-faint text-g-muted">
        <span className="font-mono">{title}</span>
        {status ? (
          <span className="flex items-center gap-1.5">
            <span aria-hidden className={cn('size-1.5 rounded-full', TERMINAL_STATUS[status].dot)} />
            {TERMINAL_STATUS[status].label}
          </span>
        ) : null}
        <button
          type="button"
          aria-label={copied === 'ok' ? 'Copied' : copied === 'blocked' ? 'Copy blocked' : 'Copy output'}
          title={copied === 'blocked' ? 'Copy blocked' : undefined}
          onClick={() => void copy()}
          className="ms-auto inline-flex size-6 items-center justify-center rounded-[7px] outline-none glass-transition hover:text-g-ink focus-visible:glass-focus"
        >
          {copied === 'ok' ? <Check className="size-3.5 text-g-ok" /> : copied === 'blocked' ? <X className="size-3.5 text-g-err" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      <div
        ref={scroller}
        role="log"
        aria-label={`${title} output`}
        aria-live="polite"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        onClick={() => live && window.getSelection()?.isCollapsed && inputRef.current?.focus()}
        className="overflow-y-auto px-3.5 py-2.5 font-mono text-[12.5px] leading-[1.6] outline-none focus-visible:glass-focus"
        style={{ height }}
      >
        {lines.map((l, i) => (
          <div key={l.id ?? i} className={cn('whitespace-pre-wrap break-words', l.kind === 'stderr' ? 'text-g-err' : l.kind === 'system' ? 'text-g-muted italic' : 'text-g-ink')}>
            {l.kind === 'input' ? <span className="select-none text-g-accent-ink">{prompt} </span> : null}
            {l.text}
          </div>
        ))}
        {live ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || !draft.trim()) return;
              onSubmit?.(draft);
              setHistory((h) => [...h, draft]);
              setCursor(null);
              setDraft('');
              pinned.current = true;
            }}
          >
            <span aria-hidden className="select-none text-g-accent-ink">
              {prompt}
            </span>
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (busy) return;
                if (e.key === 'ArrowUp' && history.length) {
                  e.preventDefault();
                  const n = cursor == null ? history.length - 1 : Math.max(0, cursor - 1);
                  setCursor(n);
                  setDraft(history[n]);
                } else if (e.key === 'ArrowDown' && cursor != null) {
                  e.preventDefault();
                  const n = cursor + 1;
                  if (n >= history.length) {
                    setCursor(null);
                    setDraft('');
                  } else {
                    setCursor(n);
                    setDraft(history[n]);
                  }
                }
              }}
              aria-label="Command"
              autoComplete="off"
              spellCheck={false}
              // read-only while busy, not disabled: disabling the focused input would drop focus to <body>
              readOnly={busy}
              aria-busy={busy || undefined}
              // glass-lint-allow focus: the caret on the prompt line is the terminal's focus indicator
              className="min-w-0 flex-1 border-0 bg-transparent p-0 font-mono text-[12.5px] text-g-ink caret-[var(--g-accent)] outline-none read-only:opacity-60"
            />
          </form>
        ) : null}
      </div>
    </div>
  );
}

export { Terminal };
