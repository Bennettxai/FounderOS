import { useId, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Folder, Folders, Sheet } from 'lucide-react';
import type { MemoryItem } from './memory-atlas';

type Props = {
  nodes: MemoryItem[]; selected?: MemoryItem;
  pick(id: string): void; hover(id: string): void;
};

export const kindName = (n: MemoryItem) => n.kind === 'markdown' ? 'Markdown' :
  n.kind === 'person' ? 'People' : n.kind === 'task' ? 'SOP' :
  (!n.kind || n.kind === 'document' || n.kind === 'file') && /\.(?:[ct]sv|xls[xmb]?|ods|numbers|gsheet)$/i.test(n.path ?? n.title) ? 'Spreadsheet' :
  n.kind ? n.kind[0]!.toUpperCase() + n.kind.slice(1) : 'Context';

type Library = {
  workspace: string; path: string[]; scope: MemoryItem[]; kind: string; results: boolean; tableKey: string;
  open(workspace: string, path: string[]): void;
  changeKind(kind: string): void;
};

// Directory profiles and git refs point to backing files. Their visible folders are topics.
function foldersOf(n: MemoryItem) {
  if (n.origin === 'organization' || n.kind === 'branch') return [n.folder];
  if (!n.path?.includes('/')) return n.kind === 'folder' || n.folder !== n.workspace ? [n.folder] : [];
  const parts = n.path.split('/');
  if (n.kind !== 'folder') parts.pop();
  parts[0] = n.folder;
  return parts;
}

export function inFolder(n: MemoryItem, path: string[]) {
  if (!path.length) return true;
  if (n.folder !== path[0]) return false;
  const parts = foldersOf(n);
  return path.every((name, i) => parts[i] === name);
}

const plural = (name: string) => ['Markdown', 'People'].includes(name) ? name
  : name === 'Branch' ? 'Branches' : name === 'Repository' ? 'Repositories' : name + 's';

function directory(nodes: MemoryItem[], workspace: string, depth: number) {
  const groups = new Map<string, {name: string; source?: string; folders: Set<string>; kinds: Set<string>; count: number}>();
  const items: MemoryItem[] = [];
  for (const n of nodes) {
    const parts = foldersOf(n);
    const name = workspace ? parts[depth] : n.workspace;
    const root = !n.path && (n.kind === 'workspace' || n.kind === 'repository') && n.title === n.workspace;
    if (!name) {
      if (!root && n.kind !== 'folder') items.push(n);
      continue;
    }
    let group = groups.get(name);
    if (!group) {
      const source = n.origin ? n.origin[0]!.toUpperCase() + n.origin.slice(1) : undefined;
      group = {name, source, folders: new Set(), kinds: new Set(), count: 0};
      groups.set(name, group);
    }
    const child = parts[workspace ? depth + 1 : 0];
    if (child) group.folders.add(child);
    if (root || n.kind === 'folder') continue;
    group.count++;
    if (!child) group.kinds.add(plural(kindName(n)));
  }
  return { items, folders: [...groups.values()].sort((a, b) => compare.compare(a.name, b.name)) };
}

const columns = ['Name', 'Workspace', 'Kind', 'Incoming', 'Outgoing'] as const;
type Column = typeof columns[number];
function value(n: MemoryItem, key: Column) {
  switch (key) {
    case 'Name': return n.path ?? n.title;
    case 'Workspace': return n.workspace;
    case 'Kind': return kindName(n);
    case 'Incoming': return n.inbound;
    case 'Outgoing': return n.degree - n.inbound;
  }
}

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const pageSize = 80;
const row = 'grid min-w-[615px] grid-cols-[minmax(205px,2fr)_minmax(140px,1fr)_94px_90px_90px] items-center px-3 text-start';

const tab = 'glass-row inline-flex shrink-0 items-center gap-1.5 rounded-input px-2 py-1.5 hover:glass-row-hover focus-visible:glass-focus aria-pressed:bg-g-card-2 aria-pressed:text-g-ink';

export function MemoryList({library, ...data}: Props & {library?: Library}) {
  const [flat, setFlat] = useState(!!(library?.results || data.selected));
  const types = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of library?.scope ?? []) {
      const name = kindName(n);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => compare.compare(a, b));
  }, [library?.scope]);
  const browsing = !!library && !flat && !library.kind && !library.results;
  const {items, folders} = useMemo(() => browsing
    ? directory(data.nodes, library.workspace, library.path.length) : {items: data.nodes, folders: []},
  [browsing, data.nodes, library?.workspace, library?.path.length]);
  if (!library) return <MemoryRows {...data} />;
  const {workspace, path, open, scope, kind, changeKind, results} = library;
  return <>
    <nav aria-label="Memory folders" className="flex max-h-24 shrink-0 flex-wrap items-center gap-1 overflow-auto border-b border-g-line px-2 py-1.5">
      <button type="button" data-memory-home className={tab + ' text-g-ink'} onClick={() => { setFlat(false); open('', []); }}>
        <Folders className="size-4 text-g-accent" />Knowledge bases
      </button>
      {workspace && [workspace, ...path].map((name, i) =>
        <button key={i} type="button" className={tab + ' min-w-0 max-w-full'} title={name}
          aria-current={i === path.length ? 'location' : undefined} onClick={() => { setFlat(false); open(workspace, path.slice(0, i)); }}>
          <ChevronRight className="size-3.5 shrink-0" /><span className="truncate">{name}</span>
        </button>)}
    </nav>
    <div role="group" aria-label="List views" className="flex max-h-24 shrink-0 flex-wrap items-center gap-1 overflow-auto border-b border-g-line px-2 py-1.5">
      {!results && <button type="button" aria-pressed={browsing} className={tab} onClick={() => {setFlat(false); changeKind('');}}>
        <Folder className="size-3.5" />Browse
      </button>}
      <button type="button" data-memory-all aria-pressed={!browsing && !kind} className={tab} onClick={() => {setFlat(true); changeKind('');}}>
        All items <span className="tabular-nums text-g-dim">{scope.length.toLocaleString()}</span>
      </button>
      {types.map(([name, count]) => <button key={name} type="button" data-memory-kind={name} aria-pressed={kind === name}
        className={tab} onClick={() => changeKind(name)}>
        {name === 'Spreadsheet' && <Sheet className="size-3.5" />}{plural(name)}
        <span className="tabular-nums text-g-dim">{count.toLocaleString()}</span>
      </button>)}
    </div>
    {browsing && data.nodes.length > 0 && !folders.length && !items.length &&
      <p className="p-4 text-center">This folder is empty.</p>}
    <MemoryRows key={JSON.stringify([library.tableKey, kind, browsing])} {...data} nodes={items}
      folders={folders} prefix={workspace && [workspace, ...path].join('/') + '/'}
      enter={name => workspace ? open(workspace, [...path, name]) : open(name, [])} />
  </>;
}

function FolderIcon({ filled }: { filled: boolean }) {
  const id = useId();
  return <svg aria-hidden="true" viewBox="0 0 120 96"
    className="w-24 max-w-full drop-shadow-[0_4px_4px_var(--gl-shade)] motion-safe:transition-transform motion-safe:group-hover:-translate-y-0.5 motion-safe:group-focus-visible:-translate-y-0.5">
    <defs>
      <linearGradient id={id} x2="0" y2="1">
        <stop stopColor="color-mix(in srgb, var(--g-series-2), white 36%)" />
        <stop offset=".4" stopColor="var(--g-series-1)" />
        <stop offset="1" stopColor="var(--g-series-5)" />
      </linearGradient>
      <linearGradient id={id + '-back'} x2="0" y2="1">
        <stop stopColor="var(--g-series-1)" />
        <stop offset=".4" stopColor="var(--g-series-5)" />
        <stop offset="1" stopColor="var(--gl-layer-well)" />
      </linearGradient>
    </defs>
    <path d="M7 18Q7 9 16 9H42Q47 9 50 12L55 17Q58 20 63 20H104Q113 20 113 29V76Q113 85 104 85H16Q7 85 7 76Z"
      fill={`url(#${id}-back)`} stroke="var(--g-series-4)" strokeOpacity=".6" />
    {filled && <rect x="14" y="25" width="92" height="45" rx="5" fill="white" fillOpacity=".85" />}
    <path d="M5 39Q5 31 13 31H107Q115 31 115 39L113 78Q112 87 103 87H17Q8 87 7 78Z"
      fill={`url(#${id})`} stroke="var(--g-series-4)" strokeOpacity=".7" />
    <path d="M7 40Q7 33 14 33H106Q113 33 113 40" fill="none" stroke="white" strokeOpacity=".58" strokeWidth="2" />
  </svg>;
}

function MemoryRows({ nodes, selected, pick, hover, folders = [], prefix = '', enter }: Props & {
  folders?: ReturnType<typeof directory>['folders']; prefix?: string; enter?(name: string): void;
}) {
  const [sort, setSort] = useState<Column>('Name');
  const [asc, setAsc] = useState(true);
  const [page, setPage] = useState(0);
  const ordered = useMemo(() => [...nodes].sort((a,b) => {
    const left = value(a, sort), right = value(b, sort);
    return (asc ? 1 : -1) * (typeof left === 'number' && typeof right === 'number'
      ? left - right : compare.compare(String(left), String(right)));
  }), [nodes, sort, asc]);
  const count = folders.length + nodes.length;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const first = Math.min(pages - 1, page) * pageSize;
  const files = ordered.slice(Math.max(first - folders.length, 0), Math.max(first + pageSize - folders.length, 0));
  return <div data-memory-list className="flex min-h-0 flex-1 flex-col text-cap">
    <div key={sort + asc + first} className="min-h-0 flex-1 overflow-auto [scrollbar-width:thin]">
      {first < folders.length && <div role="group" aria-label={prefix ? 'Folders' : 'Knowledge bases'}
        className="grid grid-cols-[repeat(auto-fill,minmax(min(144px,100%),1fr))] gap-x-1 gap-y-3 p-4">
        {folders.slice(first, first + pageSize).map(f => {
          const children = f.folders.size;
          const folderCount = children.toLocaleString() + (children === 1 ? ' folder' : ' folders');
          const itemCount = f.count.toLocaleString() + (f.count === 1 ? ' item' : ' items');
          const preview = [...f.folders, ...f.kinds].slice(0, 6).join(', ');
          return <button key={f.name} type="button" data-memory-base={prefix ? undefined : f.name}
            data-memory-folder={prefix ? f.name : undefined} aria-label={`Open ${f.name}, ${folderCount}, ${itemCount}`}
            aria-description={f.source} title={[prefix + f.name, preview].filter(Boolean).join('\n')}
            className="group glass-row glass-transition flex min-w-0 flex-col items-center gap-1 rounded-nested px-1 py-3 text-center hover:glass-row-hover focus-visible:glass-focus"
            onClick={() => enter?.(f.name)}>
            <FolderIcon filled={!!(f.count || children)} />
            <span className="line-clamp-2 max-w-full break-words text-body font-medium text-g-ink">{f.name}</span>
            <span className="tabular-nums">{folderCount} · {itemCount}</span>
            {f.source && <span className="text-faint text-g-muted">{f.source}</span>}
          </button>;
        })}
      </div>}
      {!!files.length && <div className={row + ' sticky top-0 z-10 h-10 border-b border-g-line bg-g-bg/95 backdrop-blur-md'}>
        {columns.map((col,i) => <button key={col} type="button" data-memory-sort={col}
          className={'inline-flex items-center gap-1 rounded-input px-1 hover:text-g-ink focus-visible:glass-focus ' + (i > 2 ? 'justify-end' : '')}
          onClick={() => { setPage(0); setAsc(col === sort ? !asc : i < 3); setSort(col); }}>
          {col}{col === sort && (asc ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
        </button>)}
      </div>}
      {files.map(n => <button key={n.id} type="button" data-memory-row={n.id}
        aria-pressed={n === selected} className={row + ' w-full border-b border-g-line py-2.5 hover:bg-g-card-2 focus-visible:glass-focus aria-pressed:bg-g-accent/15'}
        onClick={() => pick(n.id)} onMouseEnter={() => hover(n.id)} onMouseLeave={() => hover('')}
        onFocus={() => hover(n.id)} onBlur={() => hover('')}
        title={n.title + ' · ' + (n.path ?? n.folder)}>
        <span className="flex min-w-0 items-center gap-2 px-1">
          <span className="size-1.5 shrink-0 rounded-full" style={{ background: n.color }} />
          <span className="min-w-0">
            <span className="block truncate font-medium text-g-ink">{n.title}</span>
            <span className="block truncate text-faint">{n.path ?? n.folder}</span>
          </span>
        </span>
        <span className="truncate px-1">{n.workspace}</span>
        <span className="truncate px-1">{kindName(n)}</span>
        <span className="px-1 text-end tabular-nums text-g-ink">{n.inbound}</span>
        <span className="px-1 text-end tabular-nums text-g-ink">{n.degree - n.inbound}</span>
      </button>)}
    </div>
    {pages > 1 && <div className="flex h-10 shrink-0 items-center justify-end gap-3 border-t border-g-line px-4 tabular-nums">
      {first + 1} to {Math.min(count, first + pageSize)} of {count.toLocaleString()}
      <button type="button" aria-label="Previous page" className="rounded-input p-1 hover:text-g-ink focus-visible:glass-focus disabled:opacity-30" disabled={!first}
        onClick={() => setPage(first / pageSize - 1)}><ChevronLeft className="size-4" /></button>
      <button type="button" aria-label="Next page" className="rounded-input p-1 hover:text-g-ink focus-visible:glass-focus disabled:opacity-30" disabled={first + pageSize >= count}
        onClick={() => setPage(first / pageSize + 1)}><ChevronRight className="size-4" /></button>
    </div>}
  </div>;
}
