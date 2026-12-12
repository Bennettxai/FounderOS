import { memo, useEffect, useRef, useSyncExternalStore, useCallback } from 'react';
import { inflate, union } from '../arrange/geometry';
import type { CanvasEngine } from '../engine';
import { type GuidePainter, startMove } from '../frame/gesture';
import { useGroups } from '../hooks';
import type { CanvasGroup, Rect } from '../types';

/**
 * Group outlines (C §3.5, C-20): a labelled outline behind the members, in
 * the world (below every window). Dragging the label moves every member in
 * one batch. During a drag the outline follows the in-flight rects without
 * React.
 */
const PAD = 12;

export function GroupLayer({ engine, paintGuides }: { engine: CanvasEngine; paintGuides: GuidePainter }) {
  const groups = useGroups(engine);
  return (
    <div className="cv-groups" aria-hidden={groups.length ? undefined : true}>
      {groups.map((g) => (
        <GroupOutline key={g.id} engine={engine} group={g} paintGuides={paintGuides} />
      ))}
    </div>
  );
}

function memberRects(engine: CanvasEngine, gid: string, live?: ReadonlyMap<string, Rect>): Rect | null {
  const rs = engine.groupMembers(gid).map((w) => live?.get(w.id) ?? w.rect);
  const u = union(rs);
  return u ? inflate(u, PAD) : null;
}

const GroupOutline = memo(function GroupOutline({ engine, group, paintGuides }: { engine: CanvasEngine; group: CanvasGroup; paintGuides: GuidePainter }) {
  const el = useRef<HTMLDivElement>(null);
  // Re-render when any member changes (the list, a member's rect or state).
  const sub = useCallback((l: () => void) => engine.subscribeAnyWindow(l), [engine]);
  const key = useSyncExternalStore(sub, () =>
    engine
      .groupMembers(group.id)
      .map((w) => `${w.id}:${w.rect.x},${w.rect.y},${w.rect.w},${w.rect.h}`)
      .join('|'),
  );
  const box = memberRects(engine, group.id);

  useEffect(
    () =>
      engine.onDrag((e) => {
        const node = el.current;
        if (!node) return;
        const r = memberRects(engine, group.id, e.phase === 'move' ? e.rects : undefined);
        if (!r) return;
        node.style.transform = `translate3d(${r.x}px, ${r.y}px, 0)`;
        node.style.width = `${r.w}px`;
        node.style.height = `${r.h}px`;
      }),
    [engine, group.id, key],
  );

  if (!box) return null;
  return (
    <div ref={el} className="cv-group" data-group-id={group.id} style={{ transform: `translate3d(${box.x}px, ${box.y}px, 0)`, width: box.w, height: box.h }}>
      <button
        type="button"
        className="cv-group-label"
        data-group-label={group.id}
        aria-label={`Move group ${group.name}`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          const ids = engine
            .groupMembers(group.id)
            .filter((w) => !w.locked)
            .map((w) => w.id);
          engine.select(ids);
          startMove(engine, e.nativeEvent, e.currentTarget, ids, paintGuides);
        }}
      >
        {group.name}
      </button>
    </div>
  );
});
