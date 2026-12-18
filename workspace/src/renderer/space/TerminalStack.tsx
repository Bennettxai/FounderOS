import { AArrowDown, AArrowUp, ArrowLeft, Columns3, Maximize2, Minimize2, PanelRight, Plus, ScreenShare, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { focusTerminal, zoomTerminal } from '../terminal/terminal-runtime';
import { BarButton } from './TileFrame';
import { sessionLabel, MAX_PINNED, SESSION_DRAG, type BuildSession } from './sessions';
import { TerminalBody } from './tiles/TerminalBody';
import { AttachMedia } from '../terminal/AttachMedia';

type Tools = {
  shared: string[];
  onShare(session: BuildSession): void;
  onPin(id: string): void;
};

export function TerminalTools({ session, tools, canPin }: { session: BuildSession; tools: Tools; canPin?: boolean }) {
  const id = session.paneId;
  const selected = tools.shared.includes(id);
  return (
    <>
      <AttachMedia session={session} />
      <BarButton label="Smaller terminal text" onClick={() => zoomTerminal(id, -1)} data-font-out><AArrowDown /></BarButton>
      <BarButton label="Larger terminal text" onClick={() => zoomTerminal(id, 1)} data-font-in><AArrowUp /></BarButton>
      <BarButton label={selected ? 'Remove snapshot from Claude prompt' : 'Attach a snapshot to the next Claude prompt'}
        onClick={() => tools.onShare(session)} aria-pressed={selected} data-share-screen>
        <ScreenShare className={selected ? 'text-g-accent' : ''} />
      </BarButton>
      {canPin !== undefined && (
        <BarButton label={canPin ? 'Open in side pane' : 'Side pane full'} disabled={!canPin} onClick={() => tools.onPin(id)} data-to-stack>
          <PanelRight />
        </BarButton>
      )}
    </>
  );
}

export function TerminalStack(props: {
  width: number;
  sessions: BuildSession[];
  active: boolean;
  current: string | null;
  full: string | null;
  tools: Tools;
  onFocus(id: string): void;
  onExpand(id: string | null): void;
  onNew(): void;
  onBack(): void;
  onColumns(): void;
  onSessionDrop(id: string, into: { target: string }): void;
}) {
  const { full, sessions, tools } = props;
  return (
    <aside data-terminal-stack aria-label="Side terminals" style={{ '--stack-width': props.width + 'px' } as React.CSSProperties} className={cn(
      'flex min-h-0 flex-none flex-col border-s border-g-line',
      full ? 'absolute inset-0 z-30' : 'w-[var(--stack-width)] @max-[884px]:absolute @max-[884px]:inset-0 @max-[884px]:z-30 @max-[884px]:w-full',
    )}>
      <div className="flex h-12 shrink-0 items-center gap-2 px-1">
        <button type="button" className="btn" data-stack-back onClick={props.onBack} title="Back to canvas (Shift+Escape)">
          <ArrowLeft className="size-3.5" /> Canvas
        </button>
        <button type="button" className="btn" data-stack-columns onClick={props.onColumns} disabled={!sessions.length}>
          <Columns3 className="size-3.5" /> Stack on canvas
        </button>
        <span className="flex-1 text-end text-cap tabular-nums text-g-muted">{sessions.length}/{MAX_PINNED}</span>
        <BarButton label="New shell in side pane" disabled={sessions.length >= MAX_PINNED} onClick={props.onNew}>
          <Plus />
        </BarButton>
      </div>
      {!sessions.length && (
        <div className="grid flex-1 place-items-center rounded-nested border border-dashed border-g-line p-6 text-center text-cap text-g-muted">
          <div>
            <PanelRight className="mx-auto mb-2 size-5" />
            Open up to three terminals here with the side pane button on any session.
            <button type="button" className="btn mx-auto mt-3" onClick={props.onNew}>Start a shell</button>
          </div>
        </div>
      )}
      {sessions.map(session => {
        const id = session.paneId;
        const label = sessionLabel(session);
        const selected = id === props.current;
        const expand = () => props.onExpand(full ? null : id);
        return (
          <section key={id} hidden={!!full && full !== id} data-stack-pane={id} aria-label={label}
            className={cn('glass-float flex min-h-0 flex-1 flex-col overflow-hidden border-t border-g-line', selected && 'border-g-accent')}
            onPointerDownCapture={() => props.onFocus(id)}
            onDropCapture={e => { if (e.dataTransfer.files.length) props.onFocus(id); }}
            onDragOver={e => {
              if (!e.dataTransfer.types.includes(SESSION_DRAG)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              e.currentTarget.classList.add('bg-g-accent/15');
            }}
            onDragLeave={e => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.classList.remove('bg-g-accent/15');
            }}
            onDrop={e => {
              e.currentTarget.classList.remove('bg-g-accent/15');
              if (!e.dataTransfer.types.includes(SESSION_DRAG)) return;
              e.preventDefault();
              props.onSessionDrop(e.dataTransfer.getData(SESSION_DRAG), { target: id });
            }}
            onDoubleClick={e => {
              if (!(e.target as Element).closest('button') && (!full || (e.target as Element).closest('header'))) expand();
            }}>
            <header className="flex h-9 flex-none items-center px-1.5">
              <button type="button" title={label} onClick={() => { props.onFocus(id); focusTerminal(id); }}
                className="min-w-0 flex-1 truncate px-1 text-start text-cap font-medium text-g-ink">{label}</button>
              <TerminalTools session={session} tools={tools} />
              <BarButton label={full ? 'Show all side terminals' : 'Full screen'} onClick={expand} data-stack-expand>
                {full ? <Minimize2 /> : <Maximize2 />}
              </BarButton>
              <BarButton label="Remove from side pane and keep running" onClick={() => tools.onPin(id)} data-unpin><X /></BarButton>
            </header>
            <div className="min-h-0 flex-1">
              <TerminalBody session={session} active={props.active} focused={selected} />
            </div>
          </section>
        );
      })}
    </aside>
  );
}
