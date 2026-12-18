/**
 * The `terminal` pane kind: what Paradev's pane engine renders inside a pane
 * whose data says terminal. The component is only a place on screen. The
 * xterm and the session behind it belong to terminal-runtime.ts, keyed by the
 * pane's id, so this can unmount (its tab is hidden, the pane was dragged to
 * another tab, the workspace was switched) and mount again without the
 * terminal noticing.
 *
 * Modelled on Paradev's own TerminalPane (apps/desktop/src/renderer/routes/
 * _authenticated/_dashboard/workspace/$workspaceId/hooks/usePaneRegistry/
 * components/TerminalPane/TerminalPane.tsx, MIT, see THIRD_PARTY_NOTICES.md):
 * the mount/detach effect, the pane focus hook and the padded body.
 */
import { usePaneFocus, type RendererContext } from '@superset/panes';
import { useEffect, useRef, type MouseEvent } from 'react';
import type { PaneData, TerminalPaneData } from './pane-data';
import { mediaEvents } from './media';
import { TERMINAL_THEME } from './theme';
import { attachTerminal, detachTerminal, focusTerminal, pasteTerminalMedia, terminalContains } from './terminal-runtime';
import { useTerminalOnShow } from './shell-context';

export function TerminalPane({ context }: { context: RendererContext<PaneData> }) {
  const host = useRef<HTMLDivElement>(null);
  const paneId = context.pane.id;
  // The registry draws this for terminal panes only.
  const data = context.pane.data as TerminalPaneData;
  // Preset and folder are fixed when the pane is made; only the first mount reads them.
  const spec = useRef({ preset: data.preset, cwd: data.cwd });
  const onShow = useTerminalOnShow();

  useEffect(() => {
    const el = host.current;
    if (!el || !onShow) return;
    attachTerminal(paneId, spec.current, el);
    return () => detachTerminal(paneId, el);
  }, [paneId, onShow]);

  // The engine asks for focus when the pane is opened, split off or cycled to.
  usePaneFocus(() => { if (onShow) focusTerminal(paneId); });

  // The focused pane of the tab on show takes the keyboard whenever it comes
  // on screen: TERMINAL was opened, its tab or its workspace was switched to.
  useEffect(() => {
    if (context.isActive && onShow) focusTerminal(paneId);
  }, [context.isActive, onShow, paneId]);

  const onMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    // A click on the pane's own margin would hand the keyboard to nobody.
    if (!terminalContains(paneId, e.target as Node)) {
      e.preventDefault();
      focusTerminal(paneId);
    }
  };

  return (
    <div
      role="application"
      className="relative flex h-full w-full flex-col p-2"
      style={{ backgroundColor: TERMINAL_THEME.background }}
      data-pane-id={paneId}
      data-pane-kind="terminal"
      data-active={context.isActive || undefined}
      onMouseDown={onMouseDown}
      {...mediaEvents(files => {
        if (!context.isActive) context.actions.focus();
        void pasteTerminalMedia(paneId, files);
      })}
    >
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={host} className="h-full w-full" />
      </div>
    </div>
  );
}
