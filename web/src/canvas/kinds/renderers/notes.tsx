import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { canvasJSON, jsonBody } from '@/modules/work/http';
import { keyBetween } from '../../z/fractional';
import { uuidv7 } from '../../util/id';
import type { KindRenderer, LiveProps, SnapshotProps } from '../contract';
import { WindowState } from './shared';

/**
 * notes (C §3.9, C-44): a document of blocks (paragraph, heading, to-do,
 * bullet, code). Each block is last writer wins in server order and an
 * edit saves 500 ms after the last keystroke. Co-editing is out (SPEC §10).
 */

export type BlockKind = 'p' | 'h1' | 'h2' | 'todo' | 'bullet' | 'code';
export type Block = { id: string; doc_id: string; ord: string; kind: BlockKind; text: string; checked: boolean; version: number };
type Note = { doc: { id: string; title: string }; blocks: Block[] };

export const AUTOSAVE_MS = 500;
const noteKey = (id: string) => ['canvas', 'notes', id] as const;

export const createNoteDoc = async (title = '') => (await canvasJSON<{ doc: { id: string; title: string } }>('/notes', { method: 'POST', body: jsonBody({ title }) })).doc;
const putBlock = (doc: string, b: Block) => canvasJSON<Block>(`/notes/${doc}/blocks/${b.id}`, { method: 'PUT', body: jsonBody({ ord: b.ord, kind: b.kind, text: b.text, checked: b.checked }) });
const deleteBlock = (doc: string, id: string) => canvasJSON<void>(`/notes/${doc}/blocks/${id}`, { method: 'DELETE' });

const KIND_LABEL: Record<BlockKind, string> = { p: 'Text', h1: 'Heading', h2: 'Subheading', todo: 'To-do', bullet: 'Bullet', code: 'Code' };

function useNote(docId: string) {
  return useQuery({ queryKey: noteKey(docId), queryFn: () => canvasJSON<Note>(`/notes/${docId}`), enabled: !!docId });
}

function NotesLive({ win, active }: LiveProps) {
  const docId = win.ref?.id ?? '';
  const q = useNote(docId);
  const qc = useQueryClient();
  // The server's blocks until the first local edit; after it, this window's own copy (last writer wins on save).
  const [local, setLocal] = useState<Block[] | null>(null);
  const blocks = local ?? q.data?.blocks ?? null;
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((h) => clearTimeout(h));
  }, []);
  const save = useCallback(
    (b: Block) => {
      const t = timers.current;
      const prev = t.get(b.id);
      if (prev) clearTimeout(prev);
      t.set(
        b.id,
        setTimeout(() => {
          t.delete(b.id);
          void putBlock(docId, b).then(() => qc.invalidateQueries({ queryKey: noteKey(docId) }));
        }, AUTOSAVE_MS),
      );
    },
    [docId, qc],
  );
  if (!docId) return <WindowState title="Notes" line="This window has no document." state="empty" />;
  if (q.isError) return <WindowState title="Notes" line="The note couldn't be loaded." state="error" />;
  if (!blocks) return <WindowState title="Notes" line="Loading" state="loading" />;
  // Side effects (saves) stay out of the state updaters: React may run an updater twice.
  const update = (id: string, patch: Partial<Block>) => {
    const next = blocks.map((b) => (b.id === id ? { ...b, ...patch } : b));
    setLocal(next);
    const b = next.find((x) => x.id === id);
    if (b) save(b);
  };
  const add = (kind: BlockKind) => {
    const b: Block = { id: uuidv7(), doc_id: docId, ord: keyBetween(blocks.at(-1)?.ord ?? null, null), kind, text: '', checked: false, version: 0 };
    setLocal([...blocks, b]);
    void putBlock(docId, b);
  };
  const remove = (id: string) => {
    setLocal(blocks.filter((b) => b.id !== id));
    void deleteBlock(docId, id);
  };
  return (
    <div className="cv-notes" data-notes inert={!active || undefined}>
      {blocks.length === 0 ? <p className="cv-muted">Empty note. Add a block below.</p> : null}
      {blocks.map((b) => (
        <div key={b.id} className="cv-note-block" data-block-kind={b.kind}>
          {b.kind === 'todo' ? <Checkbox aria-label="Done" checked={b.checked} onCheckedChange={(v) => update(b.id, { checked: v === true })} /> : null}
          <Textarea
            aria-label={KIND_LABEL[b.kind]}
            value={b.text}
            maxLength={8000}
            rows={b.kind === 'code' ? 4 : 1}
            className={`cv-note-text cv-note-${b.kind}`}
            onChange={(e) => update(b.id, { text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' && b.text === '') {
                e.preventDefault();
                remove(b.id);
              }
            }}
          />
        </div>
      ))}
      <div className="cv-row" role="toolbar" aria-label="Add a block">
        {(Object.keys(KIND_LABEL) as BlockKind[]).map((k) => (
          <button key={k} type="button" className="cv-link" onClick={() => add(k)}>
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
    </div>
  );
}

function NotesSnapshot({ win }: SnapshotProps) {
  const q = useNote(win.ref?.id ?? '');
  const first = q.data?.blocks.slice(0, 6) ?? [];
  // Zoomed out, a note with nothing to preview still says what it is (never a blank frame).
  if (!win.ref?.id) return <WindowState title={win.title || 'Notes'} line="This window has no document." state="empty" />;
  if (q.data && first.length === 0) return <WindowState title={win.title || 'Notes'} line="Empty note" state="cold" />;
  return (
    <div className="cv-notes cv-notes-cold" aria-label={`${win.title || 'Notes'}, preview`}>
      {first.map((b) => (
        <p key={b.id} className={`cv-note-${b.kind}`}>
          {b.kind === 'todo' ? (b.checked ? '[x] ' : '[ ] ') : ''}
          {b.text}
        </p>
      ))}
    </div>
  );
}

export const notesRenderer: KindRenderer = {
  kind: 'notes',
  Live: NotesLive,
  Snapshot: NotesSnapshot,
  create: async () => {
    const doc = await createNoteDoc('Notes');
    return { ref: { type: 'notes_doc', id: doc.id }, props: {}, title: 'Notes' };
  },
};
