'use client';
import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import '@xterm/xterm/css/xterm.css';
import type { ITheme, Terminal as XTerm } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import { Check, Copy, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TERMINAL_STATUS, type TerminalStatus } from '@/components/ui/terminal';

export type TerminalSessionHandle = {
  /** Bytes or text from the PTY, ANSI and all. */
  write: (data: string | Uint8Array) => void;
  clear: () => void;
  focus: () => void;
  /** The xterm instance, once loaded (null before). */
  readonly xterm: XTerm | null;
};

export type TerminalSessionProps = Omit<React.ComponentProps<'div'>, 'onResize'> & {
  title?: string;
  status?: TerminalStatus;
  /** Raw keystrokes and pastes, ready for the PTY. */
  onData?: (data: string) => void;
  /** The grid after a fit: send it to the PTY. */
  onResize?: (size: { cols: number; rows: number }) => void;
  /** Lines kept above the screen. */
  scrollback?: number;
  fontSize?: number;
  height?: number | string;
  /** Called once xterm has loaded and opened. */
  onReady?: (xterm: XTerm) => void;
};

const THEME_ATTRS = ['data-ground', 'data-mode', 'data-accent', 'class', 'style'];

/** Read the kit's tokens into an xterm theme through one probe element. */
function readTheme(el: HTMLElement): ITheme {
  // a fresh probe per token: a reused one can hand back its first colour inside xterm's tree
  const c = (v: string) => {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
    probe.style.color = v;
    el.appendChild(probe);
    const out = getComputedStyle(probe).color;
    probe.remove();
    return out;
  };
  const t: ITheme = {
    background: c('var(--gl-layer-well, var(--g-well))'),
    foreground: c('var(--g-ink)'),
    cursor: c('var(--g-accent)'),
    cursorAccent: c('var(--g-bg)'),
    selectionBackground: c('color-mix(in srgb, var(--g-accent) 32%, transparent)'),
    black: c('var(--g-dim)'),
    red: c('var(--g-err)'),
    green: c('var(--g-ok)'),
    yellow: c('var(--g-warn)'),
    blue: c('var(--g-series-1)'),
    magenta: c('var(--g-series-3)'),
    cyan: c('var(--g-series-2)'),
    white: c('var(--g-muted)'),
    brightBlack: c('var(--g-muted)'),
    brightRed: c('color-mix(in srgb, var(--g-err) 75%, var(--g-ink))'),
    brightGreen: c('color-mix(in srgb, var(--g-ok) 75%, var(--g-ink))'),
    brightYellow: c('color-mix(in srgb, var(--g-warn) 75%, var(--g-ink))'),
    brightBlue: c('color-mix(in srgb, var(--g-series-1) 75%, var(--g-ink))'),
    brightMagenta: c('color-mix(in srgb, var(--g-series-3) 75%, var(--g-ink))'),
    brightCyan: c('color-mix(in srgb, var(--g-series-2) 75%, var(--g-ink))'),
    brightWhite: c('var(--g-ink)'),
  };
  return t;
}

/**
 * TerminalSession (L-W13-1): the kit's terminal frame around a real terminal emulator (xterm.js), for a PTY.
 * Bytes go in through `write()` on the ref; raw keys and pastes come out through `onData`. It fits its box and
 * reports cols and rows through `onResize`, keeps 5,000 lines of scrollback, copies the selection (⌘C or Ctrl
 * Shift C, and the Copy button), and runs full-screen programs (vim, top). Every colour is a token, re-read when the
 * ground, accent or mode changes. xterm loads when the component mounts; the frame has no backdrop-filter.
 */
const TerminalSession = React.forwardRef<TerminalSessionHandle, TerminalSessionProps>(function TerminalSession(
  { title = 'Terminal', status, onData, onResize, scrollback = 5000, fontSize = 12.5, height = 360, onReady, className, ...props },
  ref,
) {
  const host = React.useRef<HTMLDivElement>(null);
  const term = React.useRef<XTerm | null>(null);
  const fit = React.useRef<FitAddon | null>(null);
  const pending = React.useRef<(string | Uint8Array)[]>([]);
  const cb = React.useRef({ onData, onResize, onReady });
  cb.current = { onData, onResize, onReady };
  const [copied, setCopied] = React.useState<'idle' | 'ok' | 'blocked'>('idle');
  const [ready, setReady] = React.useState(false);

  React.useImperativeHandle(
    ref,
    () => ({
      write: (d) => (term.current ? term.current.write(d) : pending.current.push(d)),
      clear: () => term.current?.clear(),
      focus: () => term.current?.focus(),
      get xterm() {
        return term.current;
      },
    }),
    [],
  );

  const copy = React.useCallback(async () => {
    const t = term.current;
    if (!t) return;
    let text = t.getSelection();
    if (!text) {
      const b = t.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
      text = lines.join('\n').replace(/\n+$/, '');
    }
    let result: 'ok' | 'blocked' = 'blocked';
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        result = 'ok';
      }
    } catch {
      /* permission denied or insecure context: say so */
    }
    setCopied(result);
    window.setTimeout(() => setCopied('idle'), 1200);
  }, []);

  React.useEffect(() => {
    let disposed = false;
    let ro: ResizeObserver | null = null;
    let mo: MutationObserver | null = null;
    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      const el = host.current;
      if (disposed || !el) return;
      const font = getComputedStyle(el).getPropertyValue('--g-font-mono').trim() || 'ui-monospace, monospace';
      const t = new Terminal({ scrollback, fontSize, fontFamily: font, lineHeight: 1.25, cursorBlink: false, allowProposedApi: false, theme: readTheme(el), macOptionIsMeta: true });
      const f = new FitAddon();
      t.loadAddon(f);
      t.open(el);
      term.current = t;
      fit.current = f;
      // ⌘C (macOS) and Ctrl Shift C copy the selection instead of reaching the PTY
      t.attachCustomKeyEventHandler((e) => {
        const isCopy = e.type === 'keydown' && e.key.toLowerCase() === 'c' && ((e.metaKey && !e.ctrlKey) || (e.ctrlKey && e.shiftKey));
        if (isCopy && t.hasSelection()) {
          void copy();
          return false;
        }
        return true;
      });
      t.onData((d) => cb.current.onData?.(d));
      t.onResize(({ cols, rows }) => cb.current.onResize?.({ cols, rows }));
      for (const d of pending.current.splice(0)) t.write(d);
      const refit = () => {
        try {
          f.fit();
        } catch {
          /* hidden: no size yet */
        }
      };
      refit();
      cb.current.onResize?.({ cols: t.cols, rows: t.rows });
      ro = new ResizeObserver(refit);
      ro.observe(el);
      mo = new MutationObserver(() => (t.options.theme = readTheme(el)));
      mo.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRS });
      setReady(true);
      cb.current.onReady?.(t);
    })();
    return () => {
      disposed = true;
      ro?.disconnect();
      mo?.disconnect();
      term.current?.dispose();
      term.current = null;
      fit.current = null;
    };
    // a new scrollback or font size builds a new terminal
  }, [scrollback, fontSize, copy]);

  return (
    <div data-slot="terminal" data-variant="session" className={cn('flex w-full flex-col overflow-hidden rounded-nested glass-well bg-[var(--gl-layer-well)]', className)} {...props}>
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
          onClick={copy}
          disabled={!ready}
          aria-label={copied === 'ok' ? 'Copied' : copied === 'blocked' ? 'Copy blocked' : 'Copy selection or output'}
          className="ms-auto inline-flex size-6 items-center justify-center rounded-[7px] outline-none glass-transition hover:text-g-ink focus-visible:glass-focus disabled:opacity-45"
        >
          {copied === 'ok' ? <Check className="size-3.5 text-g-ok" /> : copied === 'blocked' ? <X className="size-3.5 text-g-err" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      <div ref={host} data-slot="terminal-screen" className="min-h-0 flex-1 px-2 py-1.5 [&_.xterm]:h-full [&_.xterm-viewport]:!bg-transparent" style={{ height }} />
    </div>
  );
});

export { TerminalSession };
