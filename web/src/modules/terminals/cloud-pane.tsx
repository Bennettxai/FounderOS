import * as React from 'react';
import type { Terminal as XTerm } from '@xterm/xterm';
import { Button } from '@/components/ui/button';
import { TerminalSession, type TerminalSessionHandle } from '@/components/ui/terminal-session';
import type { TerminalStatus } from '@/components/ui/terminal';
import { execStreamUrl } from '@/modules/compute/api';
import { execSession, type TermSession } from '@/modules/compute/ide/term';
import { TERM_COPY } from './bridge';

/**
 * A cloud terminal pane (T-37, T §3.10): the kit's TerminalSession on M06's
 * exec stream, opened with `?session=<id>` so Go ties it to the cloud
 * session row. On a machine with tmux, Go starts the shell inside
 * `tmux new -A -s fos-<id>`, so a dropped stream is opened again with the
 * same session and tmux redraws the same shell. Without tmux the stream's
 * first frame says so (compute.NoTmuxNotice), and a drop ends the terminal.
 */

/** The exec stream's address for a cloud session. */
export function cloudStreamUrl(computerId: string, sessionId: string): string {
  return `${execStreamUrl(computerId)}&${new URLSearchParams({ session: sessionId })}`;
}

/** Reconnect attempts after a drop, and the wait before each (ms). */
export const RECONNECT_DELAYS = [250, 500, 1000, 2000, 4000] as const;

/** Lines already typed into a session (Move to cloud's clone and checkout), so a remount never types them twice. */
const typed = new Set<string>();

export type CloudEnd = { reason: 'exit'; code: number } | { reason: 'connection_dropped' };

export type CloudPaneProps = {
  sessionId: string;
  computerId: string;
  title?: string;
  /** Typed once, when the stream first connects (Move to cloud's commands). */
  initialInput?: string;
  onXterm?: (x: XTerm | null) => void;
  onFocusChange?: (focused: boolean) => void;
  onEnded?: (e: CloudEnd) => void;
  onNewShell?: () => void;
};

export function CloudPane({ sessionId, computerId, title = 'Cloud terminal', initialInput, onXterm, onFocusChange, onEnded, onNewShell }: CloudPaneProps) {
  const view = React.useRef<TerminalSessionHandle>(null);
  const sess = React.useRef<TermSession | null>(null);
  const size = React.useRef({ cols: 100, rows: 30 });
  const [status, setStatus] = React.useState<TerminalStatus>('connecting');
  const [reconnecting, setReconnecting] = React.useState(false);
  const [ended, setEnded] = React.useState<CloudEnd['reason'] | null>(null);
  const ended$ = React.useEffectEvent((e: CloudEnd) => onEnded?.(e));
  const input$ = React.useEffectEvent(() => initialInput);
  const xtermChanged = React.useEffectEvent((x: XTerm | null) => onXterm?.(x));

  React.useEffect(() => {
    let live = true;
    let tmux = true;
    let exited = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      let first = true;
      const s = execSession(
        cloudStreamUrl(computerId, sessionId),
        {
          output: (d) => {
            if (first) {
              first = false;
              if (d === TERM_COPY.noTmux) tmux = false;
            }
            view.current?.write(d);
          },
          status: (st) => {
            if (!live) return;
            if (st === 'connected') {
              attempt = 0;
              setReconnecting(false);
              setStatus('connected');
              const lines = input$();
              if (lines && !typed.has(sessionId)) {
                typed.add(sessionId);
                s.send(lines);
              }
              return;
            }
            if (st !== 'closed' && st !== 'error') return;
            if (exited) return;
            // tmux kept the shell: open the stream again, same session.
            if (tmux && attempt < RECONNECT_DELAYS.length) {
              setReconnecting(true);
              setStatus('connecting');
              timer = setTimeout(() => live && connect(), RECONNECT_DELAYS[attempt++]);
              return;
            }
            setReconnecting(false);
            setStatus('closed');
            setEnded('connection_dropped');
            ended$({ reason: 'connection_dropped' });
          },
          exit: (code) => {
            if (!live || exited) return;
            exited = true;
            setReconnecting(false);
            setStatus('closed');
            setEnded('exit');
            ended$({ reason: 'exit', code });
          },
        },
        size.current,
      );
      sess.current = s;
    };
    // StrictMode replays mount effects. Start only once the mount survives
    // cleanup, so its first stream cannot tear down a shell without tmux.
    queueMicrotask(() => {
      if (live) connect();
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      sess.current?.close();
      sess.current = null;
    };
  }, [computerId, sessionId]);

  React.useEffect(() => () => xtermChanged(null), []);

  const onReady = (x: XTerm) => {
    onXterm?.(x);
    x.textarea?.addEventListener('focus', () => onFocusChange?.(true));
    x.textarea?.addEventListener('blur', () => onFocusChange?.(false));
  };

  return (
    <div data-slot="terminal-pane" data-transport="cloud" data-session={sessionId} data-state={ended ? 'ended' : reconnecting ? 'reconnecting' : status} className="relative size-full">
      <TerminalSession
        ref={view}
        title={title}
        status={ended ? 'closed' : status}
        height="100%"
        className="size-full"
        onData={(d) => sess.current?.send(d)}
        onResize={(s) => {
          size.current = s;
          sess.current?.resize(s.cols, s.rows);
        }}
        onReady={onReady}
      />
      {reconnecting ? (
        <div data-slot="terminal-reconnecting" className="absolute inset-x-3 bottom-3 rounded-nested glass-float px-3.5 py-2.5 text-body text-g-ink">
          {TERM_COPY.reconnecting}
        </div>
      ) : null}
      {ended ? (
        <div data-slot="terminal-ended" className="absolute inset-x-3 bottom-3 flex items-center gap-3 rounded-nested glass-float px-3.5 py-2.5 text-body">
          <span className="text-g-ink">{ended === 'connection_dropped' ? TERM_COPY.cloudDropped : TERM_COPY.ended}</span>
          {onNewShell ? (
            <Button size="sm" className="ms-auto" onClick={onNewShell}>
              {TERM_COPY.openNewShell}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
