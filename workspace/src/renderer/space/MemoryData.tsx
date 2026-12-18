import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Folder, Folders, Sheet } from 'lucide-react';
import { MapButton } from './Orbit';
import { type MemoryItem, scatterLayout } from './memory-atlas';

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
  if (!n.path) return n.folder === n.workspace ? [] : [n.folder];
  const parts = n.path.split('/');
  if (n.kind !== 'folder') parts.pop();
  if (parts.length) parts[0] = n.folder;
  return parts;
}

export function inFolder(n: MemoryItem, path: string[]) {
  if (path.length < 2) return !path.length || n.folder === path[0];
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
    if (!name) {
      if (n.kind !== 'folder') items.push(n);
      continue;
    }
    let group = groups.get(name);
    if (!group) {
      const source = n.origin && !workspace ? n.origin[0]!.toUpperCase() + n.origin.slice(1) : undefined;
      group = {name, source, folders: new Set(), kinds: new Set(), count: 0};
      groups.set(name, group);
    }
    const child = parts[workspace ? depth + 1 : 0];
    if (workspace && !child && n.kind === 'folder') continue;
    group.count++;
    if (child) group.folders.add(child);
    else if (n.kind !== 'folder') group.kinds.add(plural(kindName(n)));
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
      folders={folders} base={!workspace} enter={name => workspace ? open(workspace, [...path, name]) : open(name, [])} />
  </>;
}

function MemoryRows({ nodes, selected, pick, hover, folders = [], base, enter }: Props & {
  folders?: ReturnType<typeof directory>['folders']; base?: boolean; enter?(name: string): void;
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
  const folderRow = 'grid grid-cols-[minmax(0,1fr)_60px_56px_16px] items-center gap-2 px-4 text-end tabular-nums @[600px]/memory:grid-cols-[minmax(150px,4fr)_minmax(0,5fr)_70px_70px_16px]';
  return <div data-memory-list className="flex min-h-0 flex-1 flex-col text-cap">
    <div key={sort + asc + first} className="min-h-0 flex-1 overflow-auto [scrollbar-width:thin]" onMouseLeave={() => hover('')}>
      {first < folders.length && <div className={folderRow + ' h-10 border-b border-g-line'}>
        <span className="text-start">{base ? 'Knowledge base' : 'Folder'}</span>
        <span className="hidden text-start @[600px]/memory:block">Contents</span>
        <span>Folders</span><span>Items</span>
      </div>}
      {folders.slice(first, first + pageSize).map(f => <button key={'folder:' + f.name} type="button"
        data-memory-base={base ? f.name : undefined} data-memory-folder={base ? undefined : f.name}
        aria-label={`Open ${f.name}, ${f.folders.size} folder${f.folders.size === 1 ? '' : 's'}, ${f.count} item${f.count === 1 ? '' : 's'}`}
        className={folderRow + ' w-full border-b border-g-line py-3 hover:bg-g-card-2 focus-visible:glass-focus'} onClick={() => enter?.(f.name)}>
        <span className="flex min-w-0 items-center gap-2 text-start font-medium text-g-ink">
          <Folder className="size-4 shrink-0 text-g-accent" /><span className="truncate" title={f.name}>{f.name}</span>
          {f.source && <span className="hidden text-faint text-g-muted @[600px]/memory:inline">{f.source}</span>}
        </span>
        <span className="hidden truncate text-start @[600px]/memory:block">{[...f.folders, ...f.kinds].slice(0, 6).join(', ')}</span>
        <span>{f.folders.size.toLocaleString()}</span><span className="text-g-ink">{f.count.toLocaleString()}</span>
        <ChevronRight className="size-3.5" />
      </button>)}
      {!!files.length && <div className={row + ' sticky top-0 z-10 h-10 border-b border-g-line bg-g-bg/95 backdrop-blur-md'}>
        {columns.map((col,i) => <button key={col} type="button" data-memory-sort={col}
          className={'inline-flex items-center gap-1 px-1 hover:text-g-ink ' + (i > 2 ? 'justify-end' : '')}
          onClick={() => { setPage(0); setAsc(col === sort ? !asc : i < 3); setSort(col); }}>
          {col}{col === sort && (asc ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
        </button>)}
      </div>}
      {files.map(n => <button key={n.id} type="button" data-memory-row={n.id}
        aria-pressed={n === selected} className={row + ' w-full border-b border-g-line py-2.5 hover:bg-g-card-2 focus-visible:glass-focus aria-pressed:bg-g-accent/15'}
        onClick={() => pick(n.id)} onMouseEnter={() => hover(n.id)} title={n.title + ' · ' + (n.path ?? n.folder)}>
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
      <button type="button" aria-label="Previous page" className="p-1 hover:text-g-ink disabled:opacity-30" disabled={!first}
        onClick={() => setPage(first / pageSize - 1)}><ChevronLeft className="size-4" /></button>
      <button type="button" aria-label="Next page" className="p-1 hover:text-g-ink disabled:opacity-30" disabled={first + pageSize >= count}
        onClick={() => setPage(first / pageSize + 1)}><ChevronRight className="size-4" /></button>
    </div>}
  </div>;
}

export function MemoryScatter({ nodes, selected, pick, hover, onGroup }: Props & {
  onGroup(ids: string[]): void;
}) {
  const { points, horizontal, vertical, x, y } = useMemo(() => scatterLayout(nodes), [nodes]);
  const [over, setOver] = useState<typeof points[number]>();
  return <div data-memory-scatter className="relative flex min-h-0 flex-1 flex-col">
    <div className="flex min-h-0 flex-1">
      <svg viewBox="0 0 1080 600" className="h-full w-full text-[#a8baca]" role="group" aria-label="Memory connections" fontSize="15" fill="currentColor">
        {horizontal.ticks.map(t => <g key={t}>
          <path d={'M' + x(t) + ' 42V540'} stroke="currentColor" strokeOpacity=".13" />
          <text x={x(t)} y={559} textAnchor="middle">{t}</text>
        </g>)}
        {vertical.ticks.map(t => <g key={t}>
          <path d={'M74 ' + y(t) + 'H1035'} stroke="currentColor" strokeOpacity=".13" />
          <text x={63} y={y(t) + 5} textAnchor="end">{t}</text>
        </g>)}
        <text x="553" y="588" textAnchor="middle" fill="#ebf2ff">Incoming links</text>
        <text transform="translate(21 294) rotate(-90)" textAnchor="middle" fill="#ebf2ff">Outgoing links</text>
        {points.map(p => {
          const n = p.members[0]!;
          const count = p.members.length;
          const active = !!selected && p.members.includes(selected);
          const selectedColor = active ? '#fff' : !p.inbound && !p.outbound ? '#ffbf8d' : count === 1 ? n.color : '#9fc6ff';
          const { r, anchor } = p;
          const label = (count === 1 ? n.title : count + ' memories') + ' · ' + p.inbound + ' incoming · ' + p.outbound + ' outgoing';
          return <g key={p.inbound + ':' + p.outbound} transform={'translate(' + p.x + ' ' + p.y + ')'}
            data-scatter-count={count} data-scatter-point={p.inbound + ',' + p.outbound}
            onMouseEnter={() => { setOver(p); hover(count === 1 ? n.id : ''); }} onMouseLeave={() => { setOver(undefined); hover(''); }}>
            {(p.x !== anchor.x || p.y !== anchor.y) && <line x2={anchor.x-p.x} y2={anchor.y-p.y} stroke={selectedColor} strokeOpacity=".6" />}
            <MapButton label={label} onClick={() => count === 1 ? pick(n.id) : onGroup(p.members.map(m => m.id))}>
              <circle r={Math.max(7,r)} fill="transparent" />
              <circle r={r} fill={selectedColor} fillOpacity={active || over === p ? 1 : .8} stroke={selectedColor} strokeWidth={active ? 2 : .8} />
              {count >= 8 && <text textAnchor="middle" y="4" fontSize="11" fill="#0a1420" fontWeight="600">{count}</text>}
            </MapButton>
          </g>;
        })}
      </svg>
    </div>
    <div className="absolute inset-x-3 top-3 truncate text-center text-cap text-[#afc0d6]">{over ?
      (over.members.length === 1 ? over.members[0]!.title : over.members.length + ' memories') + ' · ' + over.inbound + ' incoming · ' + over.outbound + ' outgoing'
      : 'Larger circles hold more memories. Select a circle to see them.'}</div>
    <p className="px-4 pb-3 text-center text-faint text-[#afc0d6]">Log scale · Counts include folder links and shared entities. Isolated memories sit at zero.</p>
  </div>;
}
