/** One view of a workspace terminal. Moving the host never ends its session. */
import { useEffect, useRef, type MouseEvent } from 'react';
import { mediaEvents } from '../../terminal/media';
import { TERMINAL_THEME } from '../../terminal/theme';
import { attachTerminal, detachTerminal, disposeTerminal, focusTerminal, pasteTerminalMedia, retainRemoteView, terminalContains, zoomTerminal } from '../../terminal/terminal-runtime';
import type { BuildSession } from '../sessions';

type TerminalView = Pick<BuildSession, 'paneId' | 'preset' | 'cwd' | 'attach' | 'title' | 'device' | 'state'> & { machineKey?: string };

export function TerminalBody({ session, active, focused }: { session: TerminalView; active: boolean; focused: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const { paneId, preset, cwd, attach, machineKey } = session;
  const spec = useRef({ preset, cwd, attach, machineKey });
  useEffect(() => attach?.hostId ? retainRemoteView(paneId) : undefined, [paneId, attach?.hostId]);

  useEffect(() => {
    const el = host.current;
    if (!el || !active) return;
    attachTerminal(paneId, spec.current, el);
    let pinch = 0;
    function wheel(e: WheelEvent) {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      pinch += e.deltaY;
      if (Math.abs(pinch) < 12) return;
      zoomTerminal(paneId, pinch < 0 ? 1 : -1);
      pinch = 0;
    }
    el.addEventListener('wheel', wheel, { capture: true, passive: false });
    return () => {
      el.removeEventListener('wheel', wheel, true);
      detachTerminal(paneId, el);
    };
  }, [paneId, active]);

  useEffect(() => {
    if (focused && active) return focusTerminal(paneId);
    const target = document.activeElement;
    if (target instanceof HTMLElement && host.current?.contains(target)) target.blur();
  }, [focused, paneId, active]);

  const onMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (!(e.target as Element).closest('button') && !terminalContains(paneId, e.target as Node)) {
      e.preventDefault();
      focusTerminal(paneId);
    }
  };

  return (
    <div
      role="application"
      aria-label={session.title}
      data-space-terminal={paneId}
      className="relative flex h-full w-full flex-col p-2"
      style={{ backgroundColor: TERMINAL_THEME.background }}
      onMouseDown={onMouseDown}
      {...mediaEvents(files => void pasteTerminalMedia(paneId, files))}
    >
      <div ref={host} className="peer min-h-0 flex-1 overflow-hidden" />
      {session.device && session.state !== 'disconnected' && (
        <span role="status" data-connecting
          className="pointer-events-none absolute start-4 top-4 rounded-input bg-g-card-2 px-3 py-2 text-cap text-g-muted peer-has-[[data-session-id]]:hidden">
          Connecting to {session.device}…
        </span>
      )}
      {session.state === 'disconnected' && attach && (
        <button type="button" className="btn absolute end-3 bottom-3" onClick={() => {
          if (!host.current) return;
          disposeTerminal(paneId);
          attachTerminal(paneId, spec.current, host.current);
          focusTerminal(paneId);
        }}>Reconnect</button>
      )}
    </div>
  );
}
