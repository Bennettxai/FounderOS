import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Compass, FolderOpen, List, MessageCircle, Network, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import type { OptimalMapResult, OptimalWorkspace } from '../../shared/optimal-map';
import { founderos } from '../api';
import { graphLayout } from './agent-map';
import { inFolder, kindName, MemoryList } from './MemoryData';
import { MemoryViewport } from './MemoryViewport';

import { AtlasGuide } from './AtlasGuide';
import { directoryMap, type Destination } from './memory-query';

const modes = [['atlas', 'Atlas', Compass], ['list', 'List', List]] as const;
const control = 'glass-row inline-flex h-8 items-center justify-center gap-1.5 rounded-input px-2 hover:glass-row-hover focus-visible:glass-focus aria-pressed:bg-g-card-2 aria-pressed:text-g-ink';
const select = 'glass-well h-8 min-w-0 cursor-pointer truncate rounded-input bg-transparent px-2 text-g-ink focus-visible:glass-focus';

export function MemoryGraph({ workspaces:index, active=true, refresh, reading, warnings }: {
  workspaces: OptimalWorkspace[]; active?: boolean; refresh?(): void; reading?: boolean; warnings?: string[];
}) {
  const [mode, setMode] = useState<typeof modes[number][0]>('atlas');
  const [filters, setFilters] = useState(false);
  const [workspace, setWorkspace] = useState('');
  const [path, setPath] = useState<string[]>([]);
  const folder = path[0] ?? '';
  const [kind, setKind] = useState('');
  const [linksFilter, setLinksFilter] = useState('');
  const [chat,setChat]=useState(false);
  const askButton = useRef<HTMLButtonElement>(null);
  const [resultIds, setResultIds] = useState<string[]>();
  const closeGuide = () => { setChat(false); askButton.current?.focus({preventScroll:true}); };
  const workspaces=useMemo(()=>directoryMap(index),[index]);
  const [trail, setTrail] = useState<string[]>([]);
  const [depth, setDepth] = useState(0);
  const focus = trail.at(-1) ?? '';
  const localId = depth ? focus : '';
  // A workspace is a camera destination on the same map. Only the local graph has its own layout.
  const scope = localId && workspace;
  const entire=useMemo(()=>graphLayout(workspaces),[workspaces]);
  const graph=useMemo(()=>localId ? graphLayout(workspaces,scope,localId,depth) : entire,[entire,workspaces,scope,localId,depth]);
  const nodes = useMemo(() => workspace ? graph.nodes.filter(n => n.workspace === workspace) : graph.nodes, [graph, workspace]);
  const edges = useMemo(() => workspace ? graph.edges.filter(e => e.source.workspace === workspace && e.target.workspace === workspace)
    : graph.edges, [graph, workspace]);
  const [hover, setHover] = useState('');
  const [query, setQuery] = useState('');
  const [revealError, setRevealError] = useState('');
  const q = query.trim().toLowerCase();
  const selected = nodes.find(n => n.id === focus);
  const local = !!selected && depth > 0;
  const readout = nodes.find(n => n.id === hover) ?? selected;
  const kinds = useMemo(() => [...new Set(nodes.map(kindName))].sort(), [nodes]);
  const inScope = useMemo(() => {
    if (local) return nodes;
    return nodes.filter(n => inFolder(n, path) &&
      (!linksFilter || (linksFilter === 'isolated' ? n.degree === 0 : n.degree >= 10)) &&
      (!q || [n.workspace, n.title, n.folder, n.path, kindName(n)].some(v => v?.toLowerCase().includes(q))))
      .sort((a,b) => b.degree - a.degree || a.title.localeCompare(b.title));
  }, [nodes, local, path, linksFilter, q]);
  const matches = useMemo(() => !kind || local ? inScope : inScope.filter(n => kindName(n) === kind), [inScope, kind, local]);
  const matching = useMemo(() => new Set(matches), [matches]);
  const links = useMemo(() => selected ? edges.filter(e => e.source === selected || e.target === selected) : [], [edges, selected]);
  const filtering = !!(q || folder || kind || linksFilter);
  const total = workspaces.reduce((n,w) => n + w.total, 0);
  const pick = (id: string) => {
    if (id) setChat(false);
    setResultIds(undefined);
    setHover('');
    setRevealError('');
    if (!id || id === focus) { setTrail([]); setDepth(0); }
    else setTrail([...trail, id]);
  };
  const reset = () => {
    pick(''); setQuery(''); setKind(''); setLinksFilter(''); setPath([]);
  };
  const open = (name: string, parts: string[]) => {
    reset(); setWorkspace(name); setPath(parts);
  };
  const choose = (name: string, topic = '') => open(name, topic ? [topic] : []);
  const go=(target:Destination,inspect?:boolean)=>{
    choose(target.workspace,target.folder);
    setMode('atlas');
    if (target.id) setTrail([target.id]);
    if (target.local) setDepth(1);
    if (inspect) setChat(false);
  };
  const clear = () => {
    if (chat) { closeGuide(); return; }
    if (selected) pick('');
    else if (filtering) reset();
    else if (filters) setFilters(false);
    else setWorkspace('');
    setHover('');
  };
  const inspect = selected || (mode === 'atlas' && !!(kind || q || linksFilter));
  const data = { nodes: matches, selected, pick, hover: setHover };
  const reveal = async (id: string) => {
    try {
      const result = await founderos.revealMemory(id);
      setRevealError(result.ok ? '' : result.error);
    } catch { setRevealError('Could not show the file. Refresh and try again.'); }
  };
  const row = 'glass-row flex w-full items-center gap-2 rounded-input px-2 py-2 text-start hover:glass-row-hover focus-visible:glass-focus';
  const heading = 'mb-1 flex items-center justify-between px-2 text-faint font-medium uppercase tracking-widest text-g-dim';
  const topic = (n: typeof nodes[number]) => <button key={n.id} type="button" className={row} data-memory-result={!selected || undefined}
    data-memory-related={!!selected || undefined} title={n.title + ' · ' + n.workspace}
    onClick={() => pick(n.id)} onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover('')}>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-g-ink">{n.title}</span>
      <span className="block truncate text-faint">{n.path ?? n.workspace + ' · ' + n.folder}</span>
    </span>
    <span className="tabular-nums text-g-dim">{n.degree}</span>
  </button>;
  return <div data-space-ui data-memory-depth={depth} className="@container/memory flex min-h-0 min-w-0 flex-1 flex-col text-cap text-g-muted"
    onKeyDown={e => {
      if (e.key !== 'Escape' || !(selected || filtering || filters || workspace || hover || chat)) return;
      e.stopPropagation(); e.preventDefault();
      if (!chat && local) setDepth(0); else clear();
    }}>
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-g-line px-3 py-2">
      <h2 className="flex items-center gap-2 text-body font-medium text-g-ink">
        <Network className="size-4 text-g-accent" />Company Brain
      </h2>
      <label className="glass-well flex h-8 min-w-32 flex-1 items-center gap-2 rounded-pill px-3 focus-within:glass-focus">
        <Search className="size-3.5 shrink-0" />
        <input type="search" data-memory-search value={query} aria-label="Find a topic" placeholder="Search names, topics and paths"
          onChange={e => { pick(''); setQuery(e.target.value); }}
          onKeyDown={e => { if (e.key === 'Enter' && matches[0]) pick(matches[0].id); }}
          className="min-w-0 flex-1 bg-transparent text-g-ink outline-none" />
      </label>
      <span role="status" className="ms-auto truncate tabular-nums">
        {filtering && !local ? matches.length.toLocaleString() + (matches.length === 1 ? ' match' : ' matches')
          : nodes.length.toLocaleString() + (workspace || local || total === nodes.length ? '' : ' of ' + total.toLocaleString()) +
            ' items · ' + edges.length.toLocaleString() + ' links'}
      </span>
      <button type="button" ref={askButton} className={control} aria-label="Ask Conductor about Memory" aria-haspopup="dialog" data-memory-ask
        aria-expanded={chat} onClick={()=>{ setMode('atlas');setChat(!chat); }}>
        <MessageCircle className="size-4" aria-hidden/> Ask
      </button>
      {refresh && <button type="button" aria-label="Refresh Memory" title="Refresh Memory" disabled={reading}
        className={control} onClick={refresh}><RefreshCw className={'size-3.5 ' + (reading ? 'motion-safe:animate-spin' : '')} /></button>}
    </div>
    {!!warnings?.length && <details className="max-h-28 shrink-0 overflow-auto px-4 py-1.5 text-g-warn">
      <summary className="cursor-pointer">Incomplete index · {warnings.length} {warnings.length === 1 ? 'source warning' : 'source warnings'}</summary>
      {warnings.map((s,i) => <p key={i}>{s}</p>)}
    </details>}
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 py-2">
      <div className="glass-well inline-flex rounded-nested p-0.5" role="group" aria-label="Memory view">
        {modes.map(([id,label,Icon]) => <button type="button" key={id} aria-pressed={id === mode} data-memory-mode={id}
          onClick={() => { setMode(id); setChat(false); setHover(''); }} className={control}>
          <Icon className="size-3.5" />{label}
        </button>)}
      </div>
      <button type="button" data-memory-filters className={control} aria-pressed={filters} onClick={() => setFilters(!filters)}>
        <SlidersHorizontal className="size-3.5" />Filters
      </button>
      {filtering && <button type="button" aria-label="Clear filters" title="Clear filters" className={control + ' max-w-48'} onClick={reset}>
        <span className="truncate">{path.at(-1) || kind || linksFilter || 'Search'}</span><X className="size-3 shrink-0" />
      </button>}
      <select aria-label="Workspaces" value={workspace} className={select + ' ms-auto max-w-52'} onChange={e => choose(e.target.value)}>
        <option value="">All workspaces</option>
        {workspaces.map(w => <option key={w.name} value={w.name}>{w.name} ({w.nodes.length})</option>)}
      </select>
    </div>
    {filters && <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pb-2">
      <select className={select} aria-label="Kind" value={kind} onChange={e => { pick(''); setKind(e.target.value); }}>
        <option value="">All kinds</option>
        {kinds.map(k => <option key={k}>{k}</option>)}
      </select>
      {['', 'hubs', 'isolated'].map(f => <button type="button" className={control} key={f} aria-pressed={f === linksFilter}
        onClick={() => { pick(''); setLinksFilter(f); }}>
        {!f ? 'All links' : f === 'hubs' ? 'Hubs (10+)' : 'Isolated'}
      </button>)}
    </div>}
    <div className="flex min-h-0 flex-1 flex-col border-t border-g-line @[700px]/memory:flex-row">
      <div className={'relative flex min-h-0 min-w-0 flex-1 flex-col ' + (mode === 'list' ? 'glass-well' : '')}>
        {mode === 'atlas'
          ? <MemoryViewport graph={graph} active={active} automatic={!selected && !chat} resultIds={chat ? resultIds : undefined}
              local={local} workspace={workspace} folder={folder}
              focus={readout} matched={matching} hover={setHover} pick={pick} choose={choose} ask={()=>setChat(true)}
              back={()=>local && !chat ? setDepth(0) : clear()} />
          : <MemoryList key={JSON.stringify([workspace, path])} {...data} library={{
                workspace, path, open, scope: inScope, kind, changeKind: name => { pick(''); setKind(name); },
                results: !!(q || linksFilter || local), tableKey: JSON.stringify([q, linksFilter, localId]),
              }} />}
        {readout && mode === 'atlas' && <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center pe-4 ps-24">
          <div className="atlas-tools pointer-events-none max-w-full flex-nowrap items-center gap-2 px-3 py-1.5 text-g-muted">
            <span className="size-2 shrink-0 rounded-full" style={{backgroundColor: readout.color}} />
            <span data-memory-preview className="truncate text-g-ink">{readout.title}</span>
            <span className="truncate">{readout.workspace} · {readout.folder}</span>
            <span className="shrink-0 tabular-nums">{readout.degree} {readout.degree === 1 ? 'link' : 'links'}</span>
          </div>
        </div>}
        {!matches.length && <p className="glass-well pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 rounded-nested px-3 py-2 text-g-ink">No matches</p>}
        <AtlasGuide open={chat} graph={entire} selected={focus} go={go} close={closeGuide} onResults={setResultIds} />
      </div>
      <aside key={selected?.id ?? workspace} data-memory-inspector hidden={!inspect || chat} aria-label="Memory details"
        className="glass-well max-h-[38%] shrink-0 overflow-y-auto border-s border-g-line p-3 [scrollbar-width:thin] @[700px]/memory:max-h-none @[700px]/memory:w-[clamp(230px,26%,340px)]">
        {selected ? <div className="mb-3 border-b border-g-line px-2 pb-3">
          <div className="mb-2 flex items-center gap-2">
            {trail.length > 1 && <button type="button" className="glass-row rounded-pill p-1 hover:glass-row-hover focus-visible:glass-focus"
              aria-label="Previous topic" onClick={() => { setHover(''); setRevealError(''); setTrail(trail.slice(0,-1)); }}><ArrowLeft className="size-4" /></button>}
            <span className="size-2 shrink-0 rounded-full" style={{backgroundColor: selected.color}} />
            <span className="truncate">{selected.workspace}</span>
            <button type="button" className="glass-row ms-auto rounded-pill p-1 hover:glass-row-hover focus-visible:glass-focus"
              aria-label="Clear selection" onClick={clear}><X className="size-4" /></button>
          </div>
          <h3 data-memory-topic className="select-text break-words text-body font-medium text-g-ink">{selected.title}</h3>
          <p className="mt-1 break-words">{kindName(selected)} · {selected.folder}</p>
          {selected.path && <p className="mt-2 select-text break-all text-faint">{selected.path}</p>}
          {selected.modifiedAt && <p className="mt-1 text-faint">Updated {new Date(selected.modifiedAt).toLocaleDateString()}</p>}
          {selected.path && selected.kind !== 'branch' && selected.origin && ['company','knowledge','drive','repository'].includes(selected.origin) &&
            <button type="button" className={control + ' mt-2'} onClick={() => void reveal(selected.id)}>
              <FolderOpen className="size-3.5" />Show in Finder
            </button>}
          {revealError && <p role="alert" className="text-g-warn">{revealError}</p>}
          <button type="button" className="glass-convex mt-3 inline-flex items-center gap-2 rounded-pill px-3 py-1.5 text-g-ink focus-visible:glass-focus"
            aria-label={local ? 'Full graph' : 'Local graph'} onClick={() => { setMode('atlas'); setDepth(local ? 0 : 1); }}>
            <Network className="size-3.5" />{local ? 'Full graph' : 'Local graph'}
          </button>
          {local && <label className="mt-3 flex items-center gap-2">
            Depth<input type="range" aria-label="Graph depth" className="min-w-0 flex-1 accent-current" min="1" max="3"
              value={depth} onChange={e => setDepth(e.target.valueAsNumber)} />{depth}
          </label>}
        </div> : null}
        {selected ? <>
          {(['Backlinks', 'Outgoing links'] as const).map(label => {
            const incoming = label === 'Backlinks';
            const linked = links.filter(e => (incoming ? e.target : e.source) === selected)
              .map(e => incoming ? e.source : e.target).sort((a,b) => b.degree - a.degree);
            return linked.length > 0 && <details key={label} open className="mb-3"
              data-memory-backlinks={incoming || undefined} data-memory-outgoing={!incoming || undefined}>
              <summary className="cursor-pointer px-2 py-1 text-cap font-medium text-g-ink">
                {label}<span className="float-end text-g-muted">{linked.length}</span>
              </summary>
              <div className="max-h-48 overflow-y-auto [scrollbar-width:thin]">{linked.map(topic)}</div>
            </details>;
          })}
          {!links.length && <p className="px-2 py-3">No linked topics.</p>}
        </> : inspect && <>
          <h3 className={heading}>Results<span>{matches.length}</span></h3>
          {matches.slice(0,60).map(topic)}
          {matches.length > 60 && <button type="button" className={control + ' w-full'} onClick={() => setMode('list')}>
            See all {matches.length.toLocaleString()} in List
          </button>}
          {!matches.length && <p className="px-2 py-3">No items match these filters.</p>}
        </>}
      </aside>
    </div>
  </div>;
}

export function MemoryView({ active, revision }: { active: boolean; revision?: number }) {
  const [result, setResult] = useState<OptimalMapResult>();
  const [refreshKey, setRefresh] = useState(0);
  const [reading, setReading] = useState(false);
  const refresh = () => setRefresh(k => k + 1);
  useEffect(() => {
    if (!active) return;
    let current = true;
    const read = () => {
      if (document.hidden) return;
      setReading(true);
      founderos.optimalMap().then(r => { if (current) setResult(r); }, () => {
        if (current) setResult({ ok: false, error: 'Could not read company memory.' });
      }).finally(() => { if (current) setReading(false); });
    };
    read();
    const timer = setInterval(read, 60_000);
    document.addEventListener('visibilitychange', read);
    return () => { current = false; clearInterval(timer); document.removeEventListener('visibilitychange', read); };
  }, [active, revision, refreshKey]);
  return <div data-knowledge-map className="flex min-h-0 min-w-0 flex-1 flex-col">
    {result?.ok && result.workspaces.some(w => w.nodes.length)
      ? <MemoryGraph workspaces={result.workspaces} active={active} refresh={refresh} reading={reading}
          warnings={result.partial ? result.warnings?.length ? result.warnings : ['Some workspaces are unavailable.'] : undefined} />
      : <div className="m-auto text-center text-body text-g-muted">
        <p>{!result || reading ? 'Reading company memory…' : result.ok ? 'No sources available.' : result.error}</p>
        {result && !reading && <button type="button" className={control} onClick={refresh}>Try again</button>}
      </div>}
  </div>;
}
