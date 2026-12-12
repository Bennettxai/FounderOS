import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchInput } from '@/components/ui/input-group';
import { SheetBody, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { exportTracker, patchCells, studioKeys, trackerQuery, type TrackerView } from '../api';
import { StudioErrorLine, messageOf } from '../states';

type Sort = { key: string; dir: 'asc' | 'desc' } | null;

/** Paste a block of cells (tab and newline separated) starting at one cell, into editable columns only. */
export function pasteCells(text: string, rows: { id: string }[], cols: { key: string; editable: boolean }[], at: { row: number; col: number }) {
  const out: { row_id: string; column: string; value: string }[] = [];
  text
    .replace(/\r/g, '')
    .split('\n')
    .filter((l, i, all) => l !== '' || i < all.length - 1)
    .forEach((line, dr) => {
      line.split('\t').forEach((value, dc) => {
        const r = rows[at.row + dr];
        const c = cols[at.col + dc];
        if (r && c?.editable) out.push({ row_id: r.id, column: c.key, value });
      });
    });
  return out;
}

/**
 * The Tracker (§3.16, §6.9): videos or posts in a table with arrow-key
 * navigation, typing and paste into editable cells, sort, filter, and CSV or
 * xlsx export. Read-only cells are refused by the server with a reason.
 */
export function TrackerSheet({ tab, onTab }: { tab: 'videos' | 'posts'; onTab: (t: 'videos' | 'posts') => void }) {
  const q = useQuery(trackerQuery(tab));
  return (
    <>
      <SheetHeader>
        <SheetTitle>Tracker</SheetTitle>
        <SheetDescription>Every video and post, editable where it can be.</SheetDescription>
      </SheetHeader>
      <SheetBody className="flex flex-col gap-3" data-testid="tracker-sheet">
        <Tabs value={tab} onValueChange={(v) => onTab(v as 'videos' | 'posts')} variant="line">
          <TabsList aria-label="Tracker">
            <TabsTrigger value="videos">Videos</TabsTrigger>
            <TabsTrigger value="posts">Posts</TabsTrigger>
          </TabsList>
        </Tabs>
        {q.isPending ? <Skeleton lines={5} /> : q.error ? <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} /> : <Grid key={tab} sheet={tab} view={q.data} />}
      </SheetBody>
    </>
  );
}

function Grid({ sheet, view }: { sheet: 'videos' | 'posts'; view: TrackerView }) {
  const qc = useQueryClient();
  const [sort, setSort] = React.useState<Sort>(null);
  const [filter, setFilter] = React.useState('');
  const [edits, setEdits] = React.useState<Record<string, string>>({});
  const grid = React.useRef<HTMLTableElement>(null);
  const cols = view.columns;
  const rows = React.useMemo(() => {
    const base = view.rows.map((r) => ({ id: String(r.id ?? r.row_id ?? ''), r }));
    const f = filter.trim().toLowerCase();
    const filtered = f ? base.filter((x) => Object.values(x.r).some((v) => String(v ?? '').toLowerCase().includes(f))) : base;
    if (!sort) return filtered;
    return [...filtered].sort((a, b) => {
      const av = String(a.r[sort.key] ?? '');
      const bv = String(b.r[sort.key] ?? '');
      return (sort.dir === 'asc' ? 1 : -1) * av.localeCompare(bv, undefined, { numeric: true });
    });
  }, [view.rows, filter, sort]);

  const save = async (cells: { row_id: string; column: string; value: unknown }[]) => {
    if (!cells.length) return;
    try {
      const out = await patchCells(sheet, cells);
      if (out.rejected.length) toast({ title: out.rejected.map((r) => `${r.column}: ${r.reason}`).join('; '), tone: 'err' });
      else toast({ title: `${out.applied} ${out.applied === 1 ? 'cell' : 'cells'} saved`, tone: 'ok' });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.tracker(sheet) });
    }
  };
  const focusCell = (row: number, col: number) => {
    const el = grid.current?.querySelector<HTMLElement>(`[data-cell="${row}:${col}"]`);
    el?.focus();
  };
  const onKey = (e: React.KeyboardEvent<HTMLElement>, row: number, col: number) => {
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const m = moves[e.key];
    // In a field, left and right move the caret until it reaches the edge.
    const el = e.currentTarget;
    const typing = el instanceof HTMLInputElement && ((e.key === 'ArrowLeft' && (el.selectionStart ?? 0) > 0) || (e.key === 'ArrowRight' && (el.selectionEnd ?? 0) < el.value.length));
    if (m && !typing) {
      e.preventDefault();
      focusCell(Math.max(0, Math.min(rows.length - 1, row + m[0])), Math.max(0, Math.min(cols.length - 1, col + m[1])));
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      focusCell(Math.min(rows.length - 1, row + 1), col);
    }
  };
  const download = async (format: 'csv' | 'xlsx') => {
    try {
      const blob = await exportTracker(sheet, format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `studio-${sheet}.${format}`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={filter} onValueChange={setFilter} placeholder="Filter" aria-label="Filter the tracker" className="max-w-64" />
        <span className="ms-auto flex gap-1">
          <Button size="sm" variant="outline" onClick={() => void download('csv')} data-testid="export-csv">
            <Download /> CSV
          </Button>
          <Button size="sm" variant="outline" onClick={() => void download('xlsx')}>
            <Download /> xlsx
          </Button>
        </span>
      </div>
      {rows.length ? (
        <Table ref={grid} role="grid" aria-label={`Tracker: ${sheet}`} data-testid="tracker-grid">
          <TableHeader>
            <TableRow>
              {cols.map((c) => (
                <TableHead key={c.key} sort={sort?.key === c.key ? sort.dir : 'none'} onSort={() => setSort((s) => (s?.key === c.key ? (s.dir === 'asc' ? { key: c.key, dir: 'desc' } : null) : { key: c.key, dir: 'asc' }))}>
                  {c.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, ri) => (
              <TableRow key={row.id} data-row={row.id}>
                {cols.map((c, ci) => {
                  const k = `${row.id}:${c.key}`;
                  const value = edits[k] ?? String(row.r[c.key] ?? '');
                  return (
                    <TableCell key={c.key} className="p-0.5">
                      {c.editable ? (
                        <Input
                          size="sm"
                          data-cell={`${ri}:${ci}`}
                          value={value}
                          aria-label={`${c.label}, row ${ri + 1}`}
                          onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))}
                          onBlur={() => edits[k] !== undefined && edits[k] !== String(row.r[c.key] ?? '') && void save([{ row_id: row.id, column: c.key, value: edits[k] }])}
                          onKeyDown={(e) => onKey(e, ri, ci)}
                          onPaste={(e) => {
                            const text = e.clipboardData.getData('text/plain');
                            if (!text.includes('\t') && !text.includes('\n')) return;
                            e.preventDefault();
                            const cells = pasteCells(text, rows, cols, { row: ri, col: ci });
                            setEdits((x) => ({ ...x, ...Object.fromEntries(cells.map((cl) => [`${cl.row_id}:${cl.column}`, cl.value])) }));
                            void save(cells);
                          }}
                          className="min-w-24"
                        />
                      ) : (
                        <span data-cell={`${ri}:${ci}`} tabIndex={0} onKeyDown={(e) => onKey(e, ri, ci)} className="block rounded-[6px] px-2 py-1 outline-none focus-visible:glass-focus">
                          {String(row.r[c.key] ?? '')}
                        </span>
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <Muted>Nothing to track yet.</Muted>
      )}
    </div>
  );
}
