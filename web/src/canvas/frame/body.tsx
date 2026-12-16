import { Component, memo, useCallback, type ReactNode } from 'react';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import type { CanvasEngine } from '../engine';
import type { CaptureFn, KindRenderer, Level, SnapshotData } from '../kinds/contract';
import type { CanvasWindow } from '../types';

/**
 * What a frame holds (C §3.7, §3.9): the renderer's `Live` body at hot and
 * warm, its `Snapshot` at cold and frozen, or an honest state when no body
 * can run here. Nothing pretends: a kind whose renderer hasn't shipped says
 * "Not available yet".
 */
export const NOT_AVAILABLE = 'Not available yet';
export const OPERATOR_ONLY = "Runs only in the desktop app on the owner's Mac";

type Props = {
  engine: CanvasEngine;
  win: CanvasWindow;
  level: Level;
  snapshot: SnapshotData | null;
  active: boolean;
  renderer: KindRenderer<object> | undefined;
  setKeepAlive?: (connected: boolean) => void;
};

export const FrameBody = memo(function FrameBody({ engine, win, level, snapshot, active, renderer, setKeepAlive }: Props) {
  const kind = engine.kind(win.kind);
  const provideSnapshot = useCallback((fn: CaptureFn) => engine.provideSnapshot(win.id, fn), [engine, win.id]);
  const reload = useCallback(() => engine.reload(win.id), [engine, win.id]);

  if (kind?.available === 'operator_only' && !engine.operator) return <State title={kind.label} line={OPERATOR_ONLY} state="operator_only" />;
  if (!renderer) return <State title={kind?.label ?? 'Window'} line={NOT_AVAILABLE} state={kind?.available === 'reserved' ? 'reserved' : 'unavailable'} />;
  if (level === 'hot' || level === 'warm') {
    const { Live } = renderer;
    return (
      <Boundary key={`${win.id}:live`} title={kind?.label ?? 'Window'}>
        <Live win={win} level={level} active={active} provideSnapshot={provideSnapshot} setKeepAlive={setKeepAlive} />
      </Boundary>
    );
  }
  const { Snapshot } = renderer;
  return (
    <Boundary key={`${win.id}:snap`} title={kind?.label ?? 'Window'}>
      <Snapshot win={win} snapshot={snapshot} level={level} reload={reload} />
    </Boundary>
  );
});

function State({ title, line, state }: { title: string; line: string; state: string }) {
  return (
    <Empty inline className="cv-state" data-window-availability={state}>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{line}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** A renderer that throws keeps its frame, says so, and leaves every other window alone. */
class Boundary extends Component<{ title: string; children: ReactNode }, { error: boolean }> {
  override state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  override render() {
    if (this.state.error) return <State title={this.props.title} line="This window hit an error. Close and reopen it to try again." state="error" />;
    return this.props.children;
  }
}
