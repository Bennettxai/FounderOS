import { AArrowDown, AArrowUp, Folder, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { PresetId } from '../../shared/presets';
import { nextPane, SESSION_DRAG, sessionLabel, sessionLocation, type BuildSession } from '../space/sessions';
import { BarButton } from '../space/TileFrame';
import { ChatTabs, tabSlot } from '../space/ChatTabs';
import type { TabDrop, TabGroup } from '../space/space-model';
import { TerminalBody } from '../space/tiles/TerminalBody';
import type { TerminalCommand } from './commands';
import { AttachMedia } from './AttachMedia';
import { PresetsBar } from './PresetsBar';
import { focusTerminal, zoomTerminal } from './terminal-runtime';

type Props = {
  sessions: BuildSession[];
  current: string | null;
  active: boolean;
  command: TerminalCommand | null;
  onFocus(id: string): void;
  onRemove(id: string): void;
  onNew(preset: PresetId, beside?: string): void;
  onSettings(): void;
  vertical: boolean;
  tabs?: TabGroup[];
  onDetach?(id: string): void;
  onDock?(id: string, into: TabDrop): void;
  onSessionDrop?(id: string, into?: TabDrop): void;
  disableAgents: boolean;
};

// Build can focus a chat outside the mirrored panes, especially with the side pane open.
function selectedPane({ sessions, current, tabs }: Props) {
  const id = current && sessions.some(s => s.paneId === current) ? current : sessions[0]?.paneId;
  return id ? tabs?.find(g => g.ids.includes(id))?.active ?? id : null;
}

export function runCanvasCommand(props: Props, handled: { current: number }) {
  const { command, sessions } = props;
  if (!command || command.seq <= handled.current) return;
  handled.current = command.seq;
  if (!props.active) return;
  const current = selectedPane(props);
  switch (command.type) {
    case 'new': return props.onNew('shell');
    case 'close': if (current) props.onRemove(current); return;
    case 'split-right':
    case 'split-down': if (current) props.onNew('shell', current); return;
    case 'next-pane':
    case 'previous-pane': {
      const id = nextPane(sessions.map(s => s.paneId), current, command.type === 'next-pane' ? 1 : -1, props.tabs);
      if (id && id !== current) props.onFocus(id);
    }
  }
}

/** The canvas owns this layout. Scope Paradev's styles without a second drag provider or pane store. */
export function CanvasStack(props: Props) {
  const { sessions, active, vertical } = props;
  const current = selectedPane(props);
  const handled = useRef(0);
  const [drop, setDrop] = useState<TabDrop>();
  useEffect(() => { runCanvasCommand(props, handled); }, [props.command, active]);

  const groupOf = (id: string) => props.tabs?.find(g => g.ids.includes(id));
  const visible = [...new Set(sessions.map(s => groupOf(s.paneId)?.active ?? s.paneId))];
  const rows = Math.max(1, Math.ceil(visible.length / 3));
  const across = vertical ? 1 : Math.ceil(visible.length / rows);
  return (
    <div data-canvas-stack inert={!active} className="paradev flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
      <PresetsBar onSettings={props.onSettings} disabled={id => props.disableAgents && id !== 'shell'}
        onOpen={(preset, target) => target === 'split' && current ? props.onNew(preset, current) : props.onNew(preset)} />
      <div className="grid min-h-0 flex-1 auto-rows-fr grid-cols-6"
        onDragOver={e => {
          if (!e.dataTransfer.types.includes(SESSION_DRAG)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDrop(tabSlot(e.target as Element, e.clientX));
        }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(undefined); }}
        onDrop={e => {
          if (!e.dataTransfer.types.includes(SESSION_DRAG)) return;
          e.preventDefault();
          props.onSessionDrop?.(e.dataTransfer.getData(SESSION_DRAG), tabSlot(e.target as Element, e.clientX));
          setDrop(undefined);
        }}>
        {sessions.map(session => {
          const id = session.paneId;
          const group = groupOf(id);
          const index = visible.indexOf(id);
          const hidden = index < 0;
          const selected = id === current;
          const label = sessionLabel(session);
          // Six tracks let one, two or three terminals fill each row, including a short final row.
          const row = Math.floor(index / across);
          const columns = Math.min(across, visible.length - row * across);
          const select = () => { if (!selected) props.onFocus(id); };
          return (
            <section key={id} data-canvas-pane={id} aria-label={label} hidden={hidden}
              style={hidden ? { display: 'none' } : { order: index, gridColumn: 'span ' + 6 / columns }}
              onDropCapture={e => { if (e.dataTransfer.files.length) select(); }}
              className={cn('flex min-h-0 min-w-0 flex-col overflow-hidden border-t border-border', index % across !== 0 && 'border-s')}>
              <header className={cn('flex h-9 shrink-0 items-center px-1.5', selected ? 'bg-g-accent/10' : 'bg-muted/30')}>
                <button type="button" title={label} aria-pressed={selected} onClick={() => { select(); focusTerminal(id); }}
                  className="flex min-w-0 flex-1 items-center gap-2 px-1 text-start text-xs text-g-muted outline-none focus-visible:outline-1 focus-visible:outline-g-accent aria-pressed:text-g-ink">
                  <Folder className="size-3.5 shrink-0" />
                  <span className="truncate">{sessionLocation(session)}</span>
                </button>
                <AttachMedia session={session} onSelect={select} />
                <BarButton label="Smaller terminal text" onClick={() => { select(); zoomTerminal(id, -1); }}><AArrowDown /></BarButton>
                <BarButton label="Larger terminal text" onClick={() => { select(); zoomTerminal(id, 1); }}><AArrowUp /></BarButton>
                <BarButton label="Close view and keep running" data-canvas-pane-close={id} onClick={() => props.onRemove(id)}><X /></BarButton>
              </header>
              {!hidden && <ChatTabs group={group ?? { active: id, ids: [id] }} onSelect={props.onFocus}
                sessionFor={pane => sessions.find(s => s.paneId === pane)} drop={drop} onHover={setDrop}
                onMove={(from, into, e) => {
                  if (into) props.onDock?.(from, into);
                  else if (!e || document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-canvas-stack]')) props.onDetach?.(from);
                }} />}
              <div className="min-h-0 flex-1" onPointerDownCapture={select} onFocusCapture={select}>
                <TerminalBody session={session} active={active && !hidden} focused={selected} />
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
