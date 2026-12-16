import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent } from 'react';
import { Lock, Maximize2, Minus, MoreHorizontal, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { CanvasEngine } from '../engine';
import { useLevel, useUi, useWindow } from '../hooks';
import { rendererFor, renderersStore } from '../kinds/registry';
import { type GuidePainter, movingSet, startMove, startResize } from './gesture';
import { HANDLES, type Handle } from './resize';
import { FrameMenu } from './menu';
import { KindIcon } from './icons';
import { FrameBody } from './body';

/**
 * A window frame (C §3.2, C-11): a 32 px title bar (kind icon, title with
 * double-click rename, badge and status slots, Focus, Minimize, Close and
 * the `···` menu), the content with its content zoom, the inert layer over
 * an unfocused window's content, and eight resize handles. Position and
 * size are world units on a transform; gestures write them directly and
 * React catches up at pointer-up.
 */

export type FrameProps = {
  engine: CanvasEngine;
  id: string;
  paintGuides: GuidePainter;
  onFocusView?: (id: string) => void;
};

/** The runtime badge (§3.2): where the window's work runs. */
const RUNTIME: Partial<Record<string, string>> = { terminal_local: 'Local', browser_local: 'Local', terminal_cloud: 'Cloud', browser_cloud: 'Cloud', computer: 'Cloud' };

export const Frame = memo(function Frame({ engine, id, paintGuides, onFocusView }: FrameProps) {
  const win = useWindow(engine, id);
  const { level, snapshot } = useLevel(engine, id);
  const selected = useUi(engine, (u) => u.selection.has(id));
  const focused = useUi(engine, (u) => u.focusedId === id);
  const active = useUi(engine, (u) => u.activeId === id);
  useSyncExternalStore(renderersStore.subscribe, renderersStore.snapshot);
  const el = useRef<HTMLElement | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [keepAlive, setKeepAlive] = useState(false);

  const setEl = useCallback(
    (node: HTMLElement | null) => {
      el.current = node;
      engine.registerElement(id, node);
    },
    [engine, id],
  );

  // React owns the rect between gestures: whenever the window changes, place it (a gesture overwrote the DOM
  // meanwhile, or a view lays it out in screen space).
  useEffect(() => {
    if (el.current && win) engine.placeElement(id);
  }, [engine, id, win]);

  const onBarDown = useCallback(
    (e: RPointerEvent<HTMLElement>) => {
      if (e.button !== 0 || !win) return;
      // React bubbles events from portals (the ··· menu, its confirm) through the title bar: only its own DOM drags.
      if (!e.currentTarget.contains(e.target as Node)) return;
      if ((e.target as HTMLElement).closest('button, input, [data-no-drag]')) return;
      e.stopPropagation();
      const sel = engine.getUi().selection;
      if (e.shiftKey) {
        engine.select([id], 'toggle');
        return;
      }
      // A press on the title bar keeps keyboard focus on the canvas, so window keys (Delete, arrows, M) act on
      // this window; a press on its content puts focus in the window, where the content's keys go.
      e.preventDefault();
      engine.stage?.focus({ preventScroll: true });
      if (!sel.has(id)) engine.setFocus(id, { active: true });
      else engine.setFocus(id, { active: true, keepSelection: true });
      if (engine.hasScreenLayout()) return;
      if (win.locked) {
        engine.bringToFront([id]);
        return;
      }
      const ids = movingSet(engine, id);
      startMove(engine, e.nativeEvent, e.currentTarget, ids, paintGuides);
    },
    [engine, id, win, paintGuides],
  );

  // The title bar holds pointer capture while a press may become a drag, so a double-click's target is the bar
  // itself: what was under the pointer decides whether it lands on the title.
  const onBarDoubleClick = useCallback((e: RMouseEvent<HTMLElement>) => {
    const under = document.elementFromPoint(e.clientX, e.clientY) ?? (e.target as Element);
    if (!e.currentTarget.contains(under) || under.closest('button, input, [data-no-drag]')) return;
    if (under.closest('[data-window-title]')) setRenaming(true);
    else onFocusView?.(id);
  }, [id, onFocusView]);

  const onHandleDown = useCallback(
    (e: RPointerEvent<HTMLElement>, h: Handle) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      engine.setFocus(id, { active: true });
      startResize(engine, e.nativeEvent, e.currentTarget, id, h, paintGuides);
    },
    [engine, id, paintGuides],
  );

  const onInertDown = useCallback(
    (e: RPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (e.shiftKey) {
        engine.select([id], 'toggle');
        return;
      }
      // The first click focuses the window and gives its content input; it doesn't reach the content.
      // Under a screen layout (Grid) nothing overlaps, so there is no front to bring it to (and no op).
      engine.setFocus(id, { active: true, front: !engine.hasScreenLayout() });
    },
    [engine, id],
  );

  if (!win) return null;
  const renderer = rendererFor(win.kind);
  const badge = renderer?.badge?.(win) ?? null;
  const runtime = RUNTIME[win.kind];
  const cz = typeof win.props.content_zoom === 'number' ? win.props.content_zoom : 1;
  const hidden = win.state !== 'normal';
  // Disconnecting a cloud exec stream can end the shell. Only explicit connections
  // retain their DOM pane while hidden. Never promote the renderer to WebGL here.
  const bodyLevel = keepAlive && level !== 'hot' ? 'warm' : level;
  const title = win.title || engine.kind(win.kind)?.label || 'Window';

  return (
    <section
      ref={setEl}
      data-window=""
      data-window-id={id}
      data-kind={win.kind}
      data-level={level}
      data-selected={selected ? '' : undefined}
      data-focused={focused ? '' : undefined}
      data-active={active ? '' : undefined}
      data-locked={win.locked ? '' : undefined}
      data-state={win.state}
      role="group"
      aria-label={title}
      aria-roledescription="window"
      tabIndex={-1}
      hidden={hidden}
      className="cv-win glass-layer"
      style={{ transform: `translate3d(${win.rect.x}px, ${win.rect.y}px, 0)`, width: win.rect.w, height: win.rect.h, zIndex: engine.zIndexOf(id) }}
    >
      <header data-window-titlebar="" className="cv-bar" onPointerDown={onBarDown} onDoubleClick={onBarDoubleClick}>
        <KindIcon kind={win.kind} />
        {renaming ? (
          <RenameInput
            initial={win.title}
            onDone={(t) => {
              setRenaming(false);
              if (t !== null) void engine.rename(id, t);
            }}
          />
        ) : (
          <span data-window-title="" className="cv-title" title={title}>
            {title}
          </span>
        )}
        {win.locked ? <Lock aria-label="Locked" className="cv-lock" data-window-lock="" /> : null}
        <span className="cv-slots" data-window-badges="">
          {runtime ? (
            <Badge size="sm" variant="outline" data-window-runtime="">
              {runtime}
            </Badge>
          ) : null}
          {badge ? (
            <Badge size="sm" tone={badge.tone === 'neutral' ? undefined : badge.tone} data-window-status="">
              {badge.label}
            </Badge>
          ) : null}
        </span>
        <span className="cv-buttons">
          <button type="button" className="cv-btn" aria-label={`Focus ${title}`} title="Focus" data-window-action="focus" onClick={() => onFocusView?.(id)}>
            <Maximize2 />
          </button>
          <button type="button" className="cv-btn" aria-label={`Minimize ${title}`} title="Minimize" data-window-action="minimize" onClick={() => void engine.setWindowState([id], 'minimized', 'Minimize')}>
            <Minus />
          </button>
          <button
            type="button"
            className="cv-btn"
            aria-label={`Close ${title}`}
            title={win.locked ? 'Locked windows stay open' : 'Close'}
            data-window-action="close"
            disabled={win.locked}
            onClick={() => void engine.setWindowState([id], 'docked', 'Close')}
          >
            <X />
          </button>
          <FrameMenu engine={engine} win={win} trigger={<MoreHorizontal />} onRename={() => setRenaming(true)} />
        </span>
      </header>
      <div data-window-content="" className="cv-content">
        <div className="cv-zoom" style={cz === 1 ? undefined : { width: `${100 / cz}%`, height: `${100 / cz}%`, transform: `scale(${cz})` }}>
          {hidden && !keepAlive ? null : (
            <FrameBody engine={engine} win={win} level={bodyLevel} snapshot={snapshot} active={active} renderer={renderer} setKeepAlive={setKeepAlive} />
          )}
        </div>
      </div>
      {active ? null : <div className="cv-inert" data-window-inert="" onPointerDown={onInertDown} />}
      {win.locked
        ? null
        : HANDLES.map((h) => <div key={h} className={`cv-h cv-h-${h}`} data-resize-handle={h} aria-hidden onPointerDown={(e) => onHandleDown(e, h)} />)}
    </section>
  );
});

function RenameInput({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      className="cv-rename"
      aria-label="Window title"
      defaultValue={initial}
      maxLength={200}
      data-no-drag=""
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') onDone(e.currentTarget.value);
        if (e.key === 'Escape') onDone(null);
      }}
      onBlur={(e) => onDone(e.currentTarget.value)}
    />
  );
}
