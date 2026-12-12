import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { canvasJSON, jsonBody } from '@/modules/work/http';
import { keyAfter } from '../../z/fractional';
import { uuidv7 } from '../../util/id';
import type { KindRenderer, LiveProps, SnapshotProps } from '../contract';
import { WindowState } from './shared';

/**
 * canvas_board (C §3.9, C-46): pen strokes (at most 2,000 points each),
 * sticky notes and text. Each item is last writer wins; at most 2,000 a
 * board. No shape library, no connectors (Q-C-7).
 */

type Item =
  | { id: string; kind: 'stroke'; z: string; data: { points: [number, number][]; width?: number } }
  | { id: string; kind: 'sticky'; z: string; data: { x: number; y: number; w: number; h: number; text?: string } }
  | { id: string; kind: 'text'; z: string; data: { x: number; y: number; text: string; size?: number } };
type Board = { board: { id: string; title: string }; items: Item[] };

export const MAX_STROKE_POINTS = 2000;
const key = (id: string) => ['canvas', 'boards', id] as const;
type Tool = 'pen' | 'sticky' | 'text';

export const createBoardDoc = async (title = '') => (await canvasJSON<{ board: { id: string } }>('/boards', { method: 'POST', body: jsonBody({ title }) })).board;

function useBoard(id: string) {
  return useQuery({ queryKey: key(id), queryFn: () => canvasJSON<Board>(`/boards/${id}/items`), enabled: !!id });
}

const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');

function Items({ items, onText }: { items: Item[]; onText?: (it: Item, text: string) => void }) {
  return (
    <>
      <svg className="cv-board-ink" aria-hidden>
        {items.map((it) => (it.kind === 'stroke' ? <path key={it.id} d={path(it.data.points)} strokeWidth={it.data.width ?? 2} /> : null))}
      </svg>
      {items.map((it) =>
        it.kind === 'stroke' ? null : (
          <div key={it.id} className={`cv-board-${it.kind}`} style={{ left: it.data.x, top: it.data.y, ...(it.kind === 'sticky' ? { width: it.data.w, height: it.data.h } : {}) }}>
            {onText ? (
              <textarea aria-label={it.kind === 'sticky' ? 'Sticky note' : 'Text'} defaultValue={it.data.text ?? ''} maxLength={2000} onBlur={(e) => onText(it, e.target.value)} />
            ) : (
              it.data.text
            )}
          </div>
        ),
      )}
    </>
  );
}

function BoardLive({ win, active }: LiveProps) {
  const id = win.ref?.id ?? '';
  const q = useBoard(id);
  const qc = useQueryClient();
  const [tool, setTool] = useState<Tool>('pen');
  const [draft, setDraft] = useState<[number, number][] | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  if (!id) return <WindowState title="Board" line="This window has no board." state="empty" />;
  if (q.isError) return <WindowState title="Board" line="The board couldn't be loaded." state="error" />;
  if (!q.data) return <WindowState title="Board" line="Loading" state="loading" />;
  const items = q.data.items;
  const nextZ = () => keyAfter(items.at(-1)?.z ?? null);
  const at = (e: ReactPointerEvent) => {
    const r = surface.current!.getBoundingClientRect();
    const scale = r.width / (surface.current!.offsetWidth || 1);
    return [Math.round((e.clientX - r.left) / scale), Math.round((e.clientY - r.top) / scale)] as [number, number];
  };
  const save = async (it: Omit<Item, 'z'> & { z?: string }, put = false) => {
    const body = { id: it.id, kind: it.kind, data: it.data, z: it.z ?? nextZ() };
    await canvasJSON(`/boards/${id}/items${put ? `/${it.id}` : ''}`, { method: put ? 'PUT' : 'POST', body: jsonBody(body) });
    await qc.invalidateQueries({ queryKey: key(id) });
  };
  return (
    <div className="cv-board" data-board>
      <div className="cv-row" role="toolbar" aria-label="Board tools">
        {(['pen', 'sticky', 'text'] as Tool[]).map((t) => (
          <button key={t} type="button" className="cv-link" aria-pressed={tool === t} onClick={() => setTool(t)}>
            {t === 'pen' ? 'Pen' : t === 'sticky' ? 'Sticky note' : 'Text'}
          </button>
        ))}
        <span className="cv-muted">{items.length} of 2,000 items</span>
      </div>
      <div
        ref={surface}
        className="cv-board-surface"
        inert={!active || undefined}
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget && tool !== 'pen') return;
          const p = at(e);
          if (tool === 'pen') {
            e.currentTarget.setPointerCapture(e.pointerId);
            setDraft([p]);
          } else if (tool === 'sticky') void save({ id: uuidv7(), kind: 'sticky', data: { x: p[0], y: p[1], w: 180, h: 120, text: '' } });
          else void save({ id: uuidv7(), kind: 'text', data: { x: p[0], y: p[1], text: 'Text' } });
        }}
        onPointerMove={(e) => draft && draft.length < MAX_STROKE_POINTS && setDraft([...draft, at(e)])}
        onPointerUp={() => {
          if (draft && draft.length > 1) void save({ id: uuidv7(), kind: 'stroke', data: { points: draft, width: 2 } });
          setDraft(null);
        }}
      >
        <Items items={items} onText={(it, text) => void save({ ...it, data: { ...it.data, text } } as Item, true)} />
        {draft ? (
          <svg className="cv-board-ink" aria-hidden>
            <path d={path(draft)} strokeWidth={2} />
          </svg>
        ) : null}
      </div>
    </div>
  );
}

function BoardSnapshot({ win }: SnapshotProps) {
  const q = useBoard(win.ref?.id ?? '');
  return (
    <div className="cv-board cv-board-cold">
      <div className="cv-board-surface">{q.data ? <Items items={q.data.items} /> : null}</div>
    </div>
  );
}

export const boardRenderer: KindRenderer = {
  kind: 'canvas_board',
  Live: BoardLive,
  Snapshot: BoardSnapshot,
  create: async () => {
    const b = await createBoardDoc('Board');
    return { ref: { type: 'board', id: b.id }, props: {}, title: 'Board' };
  },
};
