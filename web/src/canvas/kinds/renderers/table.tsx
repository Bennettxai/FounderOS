import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { canvasFetch } from '@/modules/work/http';
import { tableSourcesQuery, type TableSource } from '@/modules/work/api';
import { activeEngine } from '../../active';
import type { KindRenderer, LiveProps, SnapshotProps } from '../contract';
import { WindowState } from './shared';

/**
 * table (C §3.9, C-45): a read-only view over one 2.1 list endpoint, read
 * with the member's own session. Rows are virtualised (only the visible
 * ones are in the DOM); the column picker writes `props.columns` through
 * the op path (one `win.set`, one undo step). There are no writable sources
 * in 2.2 (Q-C-6).
 */

export type TableProps = { source?: string; columns?: string[] };
export const ROW_PX = 28;
const OVERSCAN = 8;

/** The value at a dotted path ("items", "ideas.items"). */
export function atPath(body: unknown, path: string): unknown {
  let v: unknown = body;
  for (const k of path.split('.')) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
  return v;
}

export function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function useRows(src: TableSource | undefined) {
  return useQuery({
    queryKey: ['canvas', 'table', src?.key],
    enabled: !!src,
    queryFn: async () => {
      const res = await canvasFetch(`${src!.endpoint}${src!.query ? `?${src!.query}` : ''}`);
      if (res.status === 403) return { denied: true as const, rows: [] };
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = atPath(await res.json(), src!.rows);
      return { denied: false as const, rows: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [] };
    },
  });
}

/** Virtualised rows: only those in view (plus a few) are rendered. */
export function visibleRange(scrollTop: number, height: number, count: number): [number, number] {
  const first = Math.max(0, Math.floor(scrollTop / ROW_PX) - OVERSCAN);
  const last = Math.min(count, Math.ceil((scrollTop + height) / ROW_PX) + OVERSCAN);
  return [first, last];
}

function TableBody({ win, cold }: { win: LiveProps<TableProps>['win']; cold?: boolean }) {
  const sources = useQuery(tableSourcesQuery);
  const src = sources.data?.sources.find((s) => s.key === win.props.source);
  const rows = useRows(cold ? undefined : src);
  const [scroll, setScroll] = useState({ top: 0, height: 600 });
  if (sources.data && !src) return <WindowState title="Table" line="This table's source is no longer offered." state="empty" />;
  if (!src) return <WindowState title="Table" line="Loading" state="loading" />;
  if (cold) return <WindowState title={src.label} line="Read only" state="cold" />;
  if (rows.data?.denied) return <WindowState title={src.label} line="Not available for your role" state="role" />;
  if (rows.isError) return <WindowState title={src.label} line="The rows couldn't be loaded." state="error" />;
  if (!rows.data) return <WindowState title={src.label} line="Loading" state="loading" />;
  const cols = src.columns.filter((c) => !win.props.columns || win.props.columns.includes(c.key));
  const list = rows.data.rows;
  if (list.length === 0) return <WindowState title={src.label} line="No rows yet" state="empty" />;
  const [a, b] = visibleRange(scroll.top, scroll.height, list.length);
  return (
    <div className="cv-table-wrap">
      <div className="cv-row" data-no-drag="">
        <ColumnPicker win={win} columns={src.columns} />
        <span className="cv-muted">Read only</span>
      </div>
      <div className="cv-table" role="table" aria-label={src.label} aria-rowcount={list.length} onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })} data-table-source={src.key}>
        <div role="row" className="cv-table-head">
          {cols.map((c) => (
            <span role="columnheader" key={c.key}>
              {c.label}
            </span>
          ))}
        </div>
        <div style={{ height: list.length * ROW_PX, position: 'relative' }}>
          {list.slice(a, b).map((r, i) => (
            <div role="row" key={a + i} aria-rowindex={a + i + 2} className="cv-table-row" style={{ position: 'absolute', top: (a + i) * ROW_PX, height: ROW_PX }}>
              {cols.map((c) => (
                <span role="cell" key={c.key}>
                  {cell(r[c.key])}
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Which columns show, kept in the window's props (at least one stays). */
function ColumnPicker({ win, columns }: { win: LiveProps<TableProps>['win']; columns: TableSource['columns'] }) {
  const shown = new Set(win.props.columns ?? columns.map((c) => c.key));
  const toggle = (key: string, on: boolean) => {
    const next = columns.map((c) => c.key).filter((k) => (k === key ? on : shown.has(k)));
    if (next.length === 0) return;
    // Every column again is the default: the key leaves props.
    void activeEngine()?.setProps(win.id, { columns: next.length === columns.length ? undefined : next }, 'Change columns');
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" variant="ghost" data-table-columns="" />}>Columns</DropdownMenuTrigger>
      {/* A portal's React events still bubble to the stage (pan, marquee); the menu keeps its own pointer. */}
      <DropdownMenuContent align="start">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Columns</DropdownMenuLabel>
          {columns.map((c) => (
            <DropdownMenuCheckboxItem key={c.key} checked={shown.has(c.key)} disabled={shown.has(c.key) && shown.size === 1} onCheckedChange={(on) => toggle(c.key, on)}>
              {c.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const tableRenderer: KindRenderer<TableProps> = {
  kind: 'table',
  Live: ({ win }: LiveProps<TableProps>) => <TableBody win={win} />,
  Snapshot: ({ win }: SnapshotProps<TableProps>) => <TableBody win={win} cold />,
  badge: () => ({ label: 'Read only', tone: 'neutral' }),
};
