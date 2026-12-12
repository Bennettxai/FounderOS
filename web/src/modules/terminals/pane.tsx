import * as React from 'react';
import type { Terminal as XTerm } from '@xterm/xterm';
import { Button } from '@/components/ui/button';
import { TerminalSession, type TerminalSessionHandle } from '@/components/ui/terminal-session';
import type { TerminalStatus } from '@/components/ui/terminal';
import { daemonSession, type DaemonSession } from '@/modules/compute/ide/term';
import { TERM_COPY, termBridge, type FosTerm, type TermEndReason } from './bridge';

/**
 * One terminal pane (T-16, T §3.4, §3.6): the kit's TerminalSession on a
 * PTY-daemon session the page opened: it attaches (snapshot first) and
 * detaches on unmount, leaving the session running. A pane with no session
 * offers a new shell.
 *
 * `renderer` is the level of detail's choice (C's levels): `webgl` loads
 * @xterm/addon-webgl and falls back to the DOM renderer for good when its
 * context is lost (`onContextLost` frees the hot slot); `dom` never loads it.
 */
export type PaneProps = {
  sessionId: string | null;
  title?: string;
  workspaceId?: string;
  renderer?: 'webgl' | 'dom';
  height?: number | string;
  onXterm?: (x: XTerm | null) => void;
  onFocusChange?: (focused: boolean) => void;
  onContextLost?: () => void;
  /** Open new shell, after the program or the service ended. */
  onNewShell?: () => void;
  bridge?: FosTerm | null;
};

export function TerminalPane({ sessionId, title = 'Terminal', workspaceId, renderer = 'dom', height = '100%', onXterm, onFocusChange, onContextLost, onNewShell, bridge }: PaneProps) {
  const term = bridge === undefined ? termBridge() : bridge;
  const view = React.useRef<TerminalSessionHandle>(null);
  const sess = React.useRef<DaemonSession | null>(null);
  const [status, setStatus] = React.useState<TerminalStatus>('connecting');
  const [ended, setEnded] = React.useState<TermEndReason | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const size = React.useRef({ cols: 100, rows: 30 });
  const webglOff = React.useRef(false);
  const contextLost = React.useEffectEvent(() => onContextLost?.());
  const xtermChanged = React.useEffectEvent((x: XTerm | null) => onXterm?.(x));

  // A pane is always handed a session (the page opens the shell first), so
  // a re-render or a remount never opens a second one. The page keys panes,
  // so a different session is a fresh pane.
  React.useEffect(() => {
    if (!term || !sessionId) return;
    const s = daemonSession(
      term,
      {
        output: (d) => view.current?.write(d),
        status: (st, why) => {
          setStatus(st);
          if (st === 'error') setError(why ?? null);
        },
        exit: () => {},
        ended: (reason) => setEnded(reason),
      },
      size.current,
      sessionId,
    );
    sess.current = s;
    return () => s.detach();
  }, [term, sessionId, workspaceId]);

  React.useEffect(() => () => xtermChanged(null), []);

  // Called once, by TerminalSession, when xterm has opened.
  const onReady = (x: XTerm) => {
    onXterm?.(x);
    x.textarea?.addEventListener('focus', () => {
      onFocusChange?.(true);
      const id = sess.current?.sessionId;
      if (id && term) void term.focus(id).catch(() => undefined);
    });
    x.textarea?.addEventListener('blur', () => onFocusChange?.(false));
    if (renderer !== 'webgl' || webglOff.current) return;
    void import('@xterm/addon-webgl')
      .then(({ WebglAddon }) => {
        const gl = new WebglAddon();
        gl.onContextLoss(() => {
          // Fall back to the DOM renderer for this window and free its hot slot.
          webglOff.current = true;
          gl.dispose();
          contextLost();
        });
        x.loadAddon(gl);
      })
      .catch(() => {
        webglOff.current = true;
        contextLost();
      });
  };

  if (!term) {
    return (
      <div data-slot="terminal-pane" data-state="unavailable" className="flex size-full items-center justify-center p-6 text-body text-g-muted">
        {TERM_COPY.localElsewhere}
      </div>
    );
  }

  if (!sessionId) {
    return (
      <div data-slot="terminal-pane" data-state="empty" className="flex size-full items-center justify-center gap-3 p-6 text-body text-g-muted">
        <span>No shell in this pane.</span>
        {onNewShell ? (
          <Button size="sm" onClick={onNewShell}>
            {TERM_COPY.openNewShell}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div data-slot="terminal-pane" data-session={sessionId ?? ''} data-renderer={renderer} data-state={ended ? 'ended' : status} className="relative size-full">
      <TerminalSession
        ref={view}
        title={title}
        status={ended ? 'closed' : status}
        height={height}
        className="size-full"
        onData={(d) => sess.current?.send(d)}
        onResize={(s) => {
          size.current = s;
          sess.current?.resize(s.cols, s.rows);
        }}
        onReady={onReady}
      />
      {ended || error ? (
        <div data-slot="terminal-ended" className="absolute inset-x-3 bottom-3 flex items-center gap-3 rounded-nested glass-float px-3.5 py-2.5 text-body">
          <span className="text-g-ink">{error ?? (ended === 'daemon_stopped' ? TERM_COPY.daemonStopped : TERM_COPY.ended)}</span>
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
