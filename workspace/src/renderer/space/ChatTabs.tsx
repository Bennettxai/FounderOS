import { ArrowUpRightFromSquare, GripVertical, MessageSquare, PanelsTopLeft, Plus, SquareTerminal } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { PresetIcon } from '../terminal/PresetIcon';
import { sessionLabel, type BuildSession } from './sessions';
import type { TabDrop, TabGroup } from './space-model';
import { track } from './TileFrame';

const pane = '[data-tile], [data-canvas-pane], [data-stack-pane]';

/** Pointer capture keeps events on the source, even as a moving card covers its destination. */
export function tabDropAt(e: PointerEvent, movingCard?: string) {
  const hit = document.elementsFromPoint(e.clientX, e.clientY).find(el => {
    const frame = el.closest<HTMLElement>(pane);
    return frame && (!movingCard || frame.dataset.tile !== movingCard);
  });
  if (hit?.closest('header, [data-chat-tabs]')) return tabSlot(hit, e.clientX);
}

/** Workspace sessions can also land directly in the terminal body. */
export function tabSlot(hit: Element, x: number): TabDrop | undefined {
  const strip = hit.closest(pane)?.querySelector<HTMLElement>('[data-chat-tabs]');
  const target = strip?.dataset.chatTabs;
  if (!strip || !target) return;
  const before = hit.closest('[role=tablist]') && [...strip.querySelectorAll<HTMLElement>('[data-chat-tab]')].find(tab => {
    const box = tab.getBoundingClientRect();
    return x < box.left + box.width / 2;
  });
  return { target, before: before?.dataset.chatTab };
}

/** The canvas uses card IDs. The ADE uses the same strip with pane IDs. */
export function ChatTabs({ group, chatId, sessionFor, onSelect, onMove, onHover, drop }: {
  group: TabGroup;
  chatId?: string;
  sessionFor(id: string): BuildSession | undefined;
  onSelect(id: string): void;
  onMove(id: string, into?: TabDrop, event?: PointerEvent): void;
  onHover(drop?: TabDrop): void;
  drop?: TabDrop;
}) {
  const list = useRef<HTMLDivElement>(null);
  const pulled = useRef(false);
  const [drag, setDrag] = useState<{ x: number; y: number; label: string } | null>(null);
  const solo = group.ids.length === 1;
  const over = drop?.target === group.active;
  const selectedIndex = group.ids.indexOf(group.active);
  useLayoutEffect(() => {
    const strip = list.current;
    const tab = strip?.querySelector<HTMLElement>('[aria-selected=true]');
    if (!strip || !tab) return;
    if (tab.offsetLeft < strip.scrollLeft) strip.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > strip.scrollLeft + strip.clientWidth)
      strip.scrollLeft = tab.offsetLeft + tab.offsetWidth - strip.clientWidth;
  }, [group.active, group.ids.length, selectedIndex]);

  function start(event: ReactPointerEvent<HTMLButtonElement>, id: string) {
    if (event.button !== 0 || !list.current) return;
    pulled.current = false;
    track(event, (dx, dy, e) => {
      if (!pulled.current && Math.hypot(dx, dy) < 6) return;
      pulled.current = true;
      const into = tabDropAt(e);
      onHover(into);
      const label = into ? into.target === group.active ? 'Move tab' : 'Join as tabs'
        : solo ? 'Drop on another tab bar' : 'Separate tab';
      setDrag({ x: e.clientX, y: e.clientY, label });
    }, e => {
      setDrag(null);
      onHover();
      if (pulled.current && e?.type === 'pointerup') onMove(id, tabDropAt(e), e);
    });
  }

  return (
    <div data-chat-tabs={group.active} data-drop-target={over || undefined}
      className="flex h-10 shrink-0 items-center gap-1 border-b border-g-line px-1.5 text-cap data-[drop-target]:bg-g-accent/15">
      <div ref={list} role="tablist" aria-label="Chat tabs"
        className="relative flex min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
        {group.ids.map((id, i) => {
          const session = sessionFor(id);
          const title = session?.title ?? (id === chatId ? 'Agent chat' : 'Terminal');
          const label = session ? sessionLabel(session) : title;
          const preset = session?.agent === 'claude' || session?.agent === 'codex' ? session.agent : session?.preset;
          const active = id === group.active;
          return <button key={id} type="button" role="tab" data-chat-tab={id} aria-selected={active}
            tabIndex={active ? 0 : -1} aria-label={label} title={label + (solo ? ' · Drag to another tab bar' : ' · Drag to reorder or pull out to separate')}
            data-insert-before={over && drop.before === id || undefined}
            data-insert-after={over && !drop.before && i === group.ids.length - 1 || undefined}
            className="relative flex h-8 min-w-[76px] flex-1 cursor-grab touch-none select-none items-center gap-1.5 rounded-input border border-transparent px-2 text-g-muted outline-none transition-colors hover:bg-g-card-2 hover:text-g-ink focus-visible:outline-1 focus-visible:-outline-offset-2 focus-visible:outline-g-accent active:cursor-grabbing aria-selected:border-g-accent/45 aria-selected:bg-g-card-2 aria-selected:font-medium aria-selected:text-g-ink data-[insert-before]:before:absolute data-[insert-before]:before:inset-y-0 data-[insert-before]:before:left-0 data-[insert-before]:before:w-[3px] data-[insert-before]:before:bg-g-accent data-[insert-after]:after:absolute data-[insert-after]:after:inset-y-0 data-[insert-after]:after:right-0 data-[insert-after]:after:w-[3px] data-[insert-after]:after:bg-g-accent"
            onPointerDown={e => start(e, id)}
            onClick={e => { if (!e.detail || !pulled.current) onSelect(id); }}
            onKeyDown={e => {
              const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
              if (!keys.includes(e.key)) return;
              e.preventDefault();
              const n = group.ids.length;
              const j = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
              onSelect(group.ids[j]!);
            }}>
            <GripVertical aria-hidden className="-ms-1 size-3 shrink-0 opacity-60" />
            {preset ? <PresetIcon id={preset} className="size-3.5 shrink-0" /> : id === chatId ?
              <MessageSquare className="size-3.5 shrink-0" /> : <SquareTerminal className="size-3.5 shrink-0" />}
            <span className="truncate">{title}</span>
            {session?.state === 'working' && <span className="size-1.5 shrink-0 rounded-full bg-g-ok" aria-label="Working" />}
          </button>;
        })}
      </div>
      <span data-tab-slot title="Drop a chat or workspace session here to add a tab"
        className="flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-input border border-dashed border-g-ink/30 px-1.5 text-faint text-g-muted">
        <Plus aria-hidden className="size-3.5" /> {solo && 'Drop tab'}
      </span>
      {!solo && <button type="button" data-pop-tab aria-label="Separate active tab" title="Separate active tab"
        onClick={() => onMove(group.active)}
        className="grid size-7 shrink-0 place-items-center rounded-input text-g-muted hover:bg-g-card-2 hover:text-g-ink focus-visible:glass-focus">
        <ArrowUpRightFromSquare className="size-3.5" />
      </button>}
      {drag && createPortal(<div className="pointer-events-none fixed z-[100005] flex items-center gap-2 rounded-pill border border-g-accent bg-g-bg px-3 py-1.5 text-cap text-g-ink"
        style={{ left: drag.x + 13, top: drag.y + 12 }}>
        <PanelsTopLeft className="size-3.5" /> {drag.label}
      </div>, document.body)}
    </div>
  );
}
