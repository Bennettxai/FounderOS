import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Layers, Maximize, Maximize2, Minimize2, Play, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { SearchInput } from '@/components/ui/input-group';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Muted } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { isOpenAt, layoutBlueprintHierarchy, type BpGroup } from '@/graph/layout/blueprint';
import { graphQuery, nodeQuery, prefsQuery, putPrefs, recompile, blueprintKeys, type BlueprintGraph } from './api';
import { AskBar } from './ask-bar';
import { resolveAvatar } from '@/avatars';
import { agentsQuery } from '@/modules/agents/api';
import BlueprintCanvas, { bpAgent, createHoverStore, useHovered, type CameraApi, type HoverStore } from './canvas';
import { Inspector } from './inspector';
import {
  KINDS,
  KIND_LABEL,
  KIND_PLURAL,
  STATUSES,
  buildModel,
  drawnSpine,
  factsOf,
  focusSet,
  matches,
  operatorOf,
  parseHide,
  pathOf,
  routerOf,
  scopeKind,
  scopeName,
  searchHits,
  statusLabel,
  statusTone,
  str,
  visibleEdges,
  visibleGroups,
  visibleNodes,
  type BlueprintSearch,
  type Model,
} from './model';
import { noteRender } from './render-count';
import { useScopedKeys } from '@/modules/apps/window/scoped-keys';
import './blueprint.css';

/**
 * `/blueprint` (W08): Brody's GladOS Blueprint look over everything 2.0's
 * Blueprint does. A full-bleed canvas fills the shell's main region and the
 * chrome floats on it: the title block top left, the levels and search top
 * centre, Fit and Trace the chain top right, the legend row under them, the
 * zoom stack bottom left, the Ask bar bottom centre and the inspector at the
 * right edge. Every state keeps the layout (§3.3).
 */
const LEVELS = [
  { value: '1', label: 'Overview', icon: Minimize2 },
  { value: '2', label: 'Systems', icon: Layers },
  { value: '3', label: 'Everything', icon: Maximize2 },
] as const;

const isTyping = (el: EventTarget | null) => {
  const e = el as HTMLElement | null;
  return !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || e.isContentEditable);
};

function ago(iso: string | undefined): string {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} days ago`;
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** The subline (W08-17): components, agents, daemons, machines, when it compiled, and any failing source. */
function subline(m: Model): string {
  const c = m.counts;
  const components = m.payload.nodes.filter((n) => n.kind !== 'core').length;
  const failing = (m.payload.meta.sources ?? []).filter((s) => s.state !== 'ok').length;
  const base = `${plural(components, 'component')} · ${plural(c.agent ?? 0, 'agent')} · ${plural(c.daemon ?? 0, 'daemon')} · ${plural(c.computer ?? 0, 'machine')} · compiled ${ago(m.payload.meta.compiled_at)}`;
  return failing > 0 ? `${base}, compiled with ${failing} ${failing === 1 ? 'source' : 'sources'} failing` : base;
}

/** Fresh install: only the workspace, this install and its services (§3.5 empty). */
function isFresh(m: Model): boolean {
  return !m.payload.nodes.some((n) => n.kind === 'agent' || n.kind === 'skill' || (n.kind === 'computer' && n.data?.install !== true) || n.kind === 'department');
}

/** W08-24: the centred group takes a second row when it would come within 12 px of the title block or of Fit and Trace. */
function useChromeRows(root: React.RefObject<HTMLDivElement | null>) {
  const [rows, setRows] = React.useState<1 | 2>(1);
  React.useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const title = el.querySelector<HTMLElement>('[data-layout="blueprint.title"]');
      const centre = el.querySelector<HTMLElement>('[data-bp-centre]');
      const actions = el.querySelector<HTMLElement>('[data-layout="blueprint.actions"]');
      if (!w || !title || !centre || !actions) return;
      const cw = centre.offsetWidth;
      el.style.setProperty('--bp-cw', `${cw}px`);
      const left = (w - cw) / 2;
      const titleRight = title.offsetLeft + title.offsetWidth;
      const actionsLeft = w - 18 - actions.offsetWidth;
      setRows(left < titleRight + 12 || left + cw > actionsLeft - 12 ? 2 : 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [root]);
  return rows;
}

function Shell({
  state,
  level,
  rows,
  rootRef,
  children,
}: {
  state: string;
  level?: number;
  rows: 1 | 2;
  rootRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
}) {
  // W08-21: while the Blueprint is on screen the top bar takes the unfrosted chrome face (blueprint.css).
  // A flag on the root, set once on mount, not a body:has() rule: that one re-evaluated on every node the
  // map inserted and slowed the level change (p95 33 ms against 16.7) and the focus's style (7 to 17 ms).
  React.useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-bp-screen', '');
    return () => root.removeAttribute('data-bp-screen');
  }, []);
  return (
    <div
      ref={rootRef}
      className="bp-screen"
      data-testid="bp-page"
      data-state={state}
      data-level={level}
      data-chrome-rows={rows}
      data-layout="blueprint.canvas"
      data-layout-content=""
    >
      {children}
    </div>
  );
}

export function BlueprintScreen({ search, onSearch }: { search: BlueprintSearch; onSearch: (s: Partial<BlueprintSearch>) => void }) {
  const qc = useQueryClient();
  const graph = useQuery(graphQuery);
  const prefs = useQuery(prefsQuery);
  const [recompiling, setRecompiling] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const rows = useChromeRows(rootRef);

  const onRecompile = async () => {
    setRecompiling(true);
    try {
      await recompile();
      await qc.invalidateQueries({ queryKey: blueprintKeys.graph });
      await qc.invalidateQueries({ queryKey: ['blueprint', 'node'] });
    } finally {
      setRecompiling(false);
    }
  };

  const title = (caption: React.ReactNode, extra?: React.ReactNode) => (
    <div className="bp-chrome bp-title" data-chrome="" data-layout="blueprint.title">
      <h1>Blueprint</h1>
      <div className="bp-subline" data-testid="bp-subline">
        {caption}
        {extra}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                className="-my-1 ms-1 size-5 align-middle"
                aria-label="Recompile"
                onClick={() => void onRecompile()}
                disabled={recompiling}
                busy={recompiling}
                data-testid="bp-recompile"
              />
            }
          >
            <RefreshCw aria-hidden />
          </TooltipTrigger>
          <TooltipContent>Read every registry again now</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );

  if (graph.isPending) {
    return (
      <Shell state="loading" rows={rows} rootRef={rootRef}>
        <div className="bp-canvas" data-layout="blueprint.stage">
          <div className="bp-grid" aria-hidden />
        </div>
        {title(<Skeleton className="inline-block h-3 w-52 align-middle" />)}
        <ChromeSkeleton />
        <Skeleton
          className="bp-chrome"
          style={{
            left: '50%',
            top: '22%',
            width: 'min(900px, 70%)',
            height: '52%',
            translate: '-50% 0',
            borderRadius: 34,
          }}
          data-testid="bp-skeleton"
        />
      </Shell>
    );
  }
  if (graph.isError) {
    return (
      <Shell state="error" rows={rows} rootRef={rootRef}>
        <div className="bp-canvas" data-layout="blueprint.stage">
          <div className="bp-grid" aria-hidden />
        </div>
        {title('The Blueprint could not compile.')}
        <ChromeSkeleton />
        <Card className="bp-chrome bp-float-error" padding="sm" data-chrome="">
          <ErrorLine
            data-testid="bp-error"
            action={
              <Button size="sm" variant="ghost" onClick={() => void graph.refetch()}>
                Retry
              </Button>
            }
          >
            {graph.error.message}
          </ErrorLine>
        </Card>
      </Shell>
    );
  }
  return <Ready payload={graph.data} search={search} onSearch={onSearch} prefs={prefs.data} title={title} rows={rows} rootRef={rootRef} />;
}

/** The chrome's shapes while there is nothing to drive them: levels, search, Fit and Trace, the legend. */
function ChromeSkeleton() {
  return (
    <>
      <div className="bp-chrome bp-center" data-bp-centre="">
        <Skeleton className="bp-levels rounded-pill" data-layout="blueprint.views" />
        <Skeleton className="bp-search h-[34px] rounded-pill" data-layout="blueprint.search" />
      </div>
      <div className="bp-chrome bp-actions" data-layout="blueprint.actions">
        <Skeleton className="h-7 w-[60px] rounded-pill" />
        <Skeleton className="h-7 w-32 rounded-pill" />
      </div>
      <div className="bp-chrome bp-legend flex gap-1.5 overflow-hidden" data-layout="blueprint.legend">
        {KINDS.map((k) => (
          <Skeleton key={k} className="h-6 w-20 flex-none rounded-pill" />
        ))}
      </div>
    </>
  );
}

type ReadyProps = {
  payload: BlueprintGraph;
  search: BlueprintSearch;
  onSearch: (s: Partial<BlueprintSearch>) => void;
  prefs: { level: number; hidden_kinds: string[]; inspector_open: boolean } | undefined;
  title: (caption: React.ReactNode, extra?: React.ReactNode) => React.ReactNode;
  rows: 1 | 2;
  rootRef: React.RefObject<HTMLDivElement | null>;
};

function Ready({ payload, search, onSearch, prefs, title, rows, rootRef }: ReadyProps) {
  noteRender('screen');
  const qc = useQueryClient();
  const model = React.useMemo(() => buildModel(payload), [payload]);
  const level = Math.min(3, Math.max(1, search.level ?? prefs?.level ?? 2)) as 1 | 2 | 3;
  const hiddenKey = search.hide ?? (prefs?.hidden_kinds ?? []).join(',');
  const hidden = React.useMemo(() => parseHide(hiddenKey), [hiddenKey]);
  const inspectorOpen = search.inspector !== undefined ? search.inspector === 1 : (prefs?.inspector_open ?? true);
  const focus = search.focus && (model.nodes.has(search.focus) || model.groups.has(search.focus) || model.containers.has(search.focus)) ? search.focus : null;
  const [q, setQ] = React.useState(search.q ?? '');
  const [statuses, setStatuses] = React.useState<Set<string>>(new Set());
  const [toggled, setToggled] = React.useState<Set<string>>(new Set());
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [tracing, setTracing] = React.useState(false);
  const reduced = useReducedMotion();
  const hover = React.useMemo(() => createHoverStore(), []);
  const cameraRef = React.useRef<CameraApi | null>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);

  const savePrefs = (body: Parameters<typeof putPrefs>[0]) =>
    void putPrefs(body)
      .then((p) => qc.setQueryData(blueprintKeys.prefs, p))
      .catch(() => undefined);

  const drawnNodes = React.useMemo(() => visibleNodes(model, hidden, statuses), [model, hidden, statuses]);
  const drawn = React.useMemo(() => new Set(drawnNodes.map((n) => n.id)), [drawnNodes]);
  const groups = React.useMemo(() => visibleGroups(model, hidden), [model, hidden]);
  const edges = React.useMemo(() => visibleEdges(model, drawn), [model, drawn]);
  const spine = React.useMemo(() => drawnSpine(model, drawn), [model, drawn]);
  // A level change or a group toggle redraws hundreds of cards: React renders it as a
  // deferred update in slices, so the controls answer at once and no task runs long (§6).
  const drawnLevel = React.useDeferredValue(level);
  const drawnToggled = React.useDeferredValue(toggled);
  const layout = React.useMemo(
    () =>
      layoutBlueprintHierarchy({
        containers: payload.meta.containers,
        groups: groups as BpGroup[],
        nodes: drawnNodes,
        isOpen: (g) => isOpenAt(drawnLevel, g, drawnToggled),
        operatorId: operatorOf(model),
        routerId: routerOf(model),
      }),
    [payload.meta.containers, groups, drawnNodes, drawnLevel, drawnToggled, model],
  );
  const focused = React.useMemo(() => focusSet(model, focus), [model, focus]);
  const searchSet = React.useMemo(() => (q.trim() ? new Set(drawnNodes.filter((n) => matches(n, q)).map((n) => n.id)) : null), [drawnNodes, q]);
  const hits = React.useMemo(() => searchHits(model, q, drawn), [model, q, drawn]);
  const problemIds = React.useMemo(() => new Set(model.problems.flatMap((p) => [p.node_id ?? '', p.edge?.source ?? ''])), [model]);
  const realProblems = model.problems.filter((p) => p.code !== 'source_unavailable');

  const onSearchRef = React.useRef(onSearch);
  React.useEffect(() => {
    onSearchRef.current = onSearch;
  }, [onSearch]);
  const select = React.useCallback((id: string | null) => {
    cameraRef.current?.cancelTrace();
    onSearchRef.current({ focus: id ?? undefined });
  }, []);
  const focusAndFly = React.useCallback(
    (id: string) => {
      // Open the groups on its path so it is drawn.
      const path = pathOf(model, id);
      setToggled((t) => {
        const next = new Set(t);
        for (const s of path) {
          const g = model.groups.get(s.id);
          if (g && !isOpenAt(level, g, t) && s.id !== id) next.add(s.id);
        }
        return next;
      });
      select(id);
      requestAnimationFrame(() => requestAnimationFrame(() => cameraRef.current?.flyTo(id)));
    },
    [model, level, select],
  );
  const focusRef = React.useRef(focusAndFly);
  React.useEffect(() => {
    focusRef.current = focusAndFly;
  }, [focusAndFly]);
  const focusStable = React.useCallback((id: string) => focusRef.current(id), []);
  const toggleGroup = React.useCallback((gid: string) => {
    setToggled((t) => {
      const n = new Set(t);
      if (n.has(gid)) n.delete(gid);
      else n.add(gid);
      return n;
    });
  }, []);

  const setLevel = (v: string) => {
    const l = Number(v) as 1 | 2 | 3;
    if (![1, 2, 3].includes(l)) return;
    setToggled(new Set());
    onSearch({ level: l });
    savePrefs({ level: l });
  };
  const toggleKind = (k: string) => {
    const next = new Set(hidden);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    const list = [...next].sort();
    onSearch({ hide: list.join(',') });
    savePrefs({ hidden_kinds: list });
  };
  const setInspector = (open: boolean) => {
    onSearch({ inspector: open ? 1 : 0 });
    savePrefs({ inspector_open: open });
  };
  const setQuery = (v: string) => {
    setQ(v);
    setSearchOpen(v.trim().length > 0);
    onSearch({ q: v || undefined });
  };
  const path = focus ? pathOf(model, focus) : [];
  const traceChain = () => {
    if (tracing) return;
    cameraRef.current?.trace(focus && path.length > 1 ? path.map((s) => s.id) : null);
  };

  const scoped = useScopedKeys();
  // Keyboard (§3.4): / search, i inspector, f fit all, t fit top, + - zoom, Esc cancels a trace, then clears.
  React.useEffect(() => {
    const on = scoped((e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        if (cameraRef.current?.cancelTrace()) return;
        if (isTyping(e.target)) {
          setQuery('');
          (e.target as HTMLElement).blur();
        } else onSearch({ focus: undefined });
        return;
      }
      if (isTyping(e.target)) return;
      const k = e.key;
      if (k === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (k === 'i') setInspector(!inspectorOpen);
      else if (k === 'f') cameraRef.current?.fitAll();
      else if (k === 't') cameraRef.current?.fitTop();
      else if (k === '+' || k === '=') cameraRef.current?.zoom(1.25);
      else if (k === '-' || k === '_') cameraRef.current?.zoom(0.8);
    });
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  // Screen context (SPEC §7.5): level, focus and its scope text, hidden kinds, problems.
  const detail = useQuery({ ...nodeQuery(focus ?? ''), enabled: !!focus });
  useScreenContext({
    title: 'Blueprint',
    summary: [
      `Level ${level} (${LEVELS[level - 1].label}).`,
      focus ? `Focused: ${scopeName(model, focus)}.` : 'Nothing focused.',
      detail.data?.scope_text ?? '',
      hidden.size ? `Hidden kinds: ${[...hidden].join(', ')}.` : '',
      `Problems: ${realProblems.length}.`,
    ]
      .filter(Boolean)
      .join('\n'),
    selectedIds: focus ? [focus] : [],
  });

  const kind = scopeKind(model, focus);
  const fresh = isFresh(model);
  const showInspector = inspectorOpen && !!focus;

  return (
    <Shell state={fresh ? 'empty' : 'ready'} level={level} rows={rows} rootRef={rootRef}>
      <BlueprintCanvas
        model={model}
        layout={layout}
        drawn={drawn}
        edges={edges}
        spine={spine}
        level={drawnLevel}
        focusId={focus}
        focus={focused}
        search={searchSet}
        problems={problemIds}
        reduced={reduced}
        hover={hover}
        inspectorOpen={inspectorOpen}
        onSelect={select}
        onToggle={toggleGroup}
        onTracing={setTracing}
        cameraRef={cameraRef}
      />
      {title(
        <span>{subline(model)}</span>,
        realProblems.length > 0 ? (
          <Badge tone="err" size="sm" className="ms-1.5 align-middle" data-testid="bp-problems">
            {plural(realProblems.length, 'problem')}
          </Badge>
        ) : undefined,
      )}
      <div className="bp-chrome bp-center" data-chrome="" data-bp-centre="">
        <ToggleGroup
          value={[String(level)]}
          onValueChange={(v) => v[0] && setLevel(v[0])}
          aria-label="Disclosure level"
          size="sm"
          className="bp-levels"
          data-testid="bp-levels"
          data-layout="blueprint.views"
        >
          {LEVELS.map((l) => (
            <ToggleGroupItem key={l.value} value={l.value} data-level={l.value}>
              <l.icon aria-hidden />
              {l.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Popover open={searchOpen && hits.length > 0} onOpenChange={setSearchOpen}>
          <PopoverTrigger render={<div className="bp-search" data-layout="blueprint.search" />} nativeButton={false}>
            <SearchInput
              ref={searchRef}
              value={q}
              onValueChange={setQuery}
              shortcut="/"
              placeholder="Search the system"
              aria-label="Search the Blueprint"
              data-testid="bp-search"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && hits[0]) {
                  e.preventDefault();
                  setSearchOpen(false);
                  focusAndFly(hits[0].id);
                }
              }}
            />
          </PopoverTrigger>
          <PopoverContent className="w-80" align="start" initialFocus={false} finalFocus={false}>
            <ItemGroup data-testid="bp-hits">
              {hits.map((h) => (
                <Item key={h.id} size="sm" data-hit={h.id} onClick={() => (setSearchOpen(false), focusAndFly(h.id))}>
                  <ItemContent>
                    <ItemTitle>{h.label}</ItemTitle>
                    <ItemDescription>{[...h.path.slice(0, -1), KIND_LABEL[h.kind] ?? h.kind].join(' > ')}</ItemDescription>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          </PopoverContent>
        </Popover>
      </div>
      <div className="bp-chrome bp-actions" data-chrome="" data-layout="blueprint.actions">
        <Tooltip>
          <TooltipTrigger
            render={<Button size="sm" variant="outline" className="h-7" aria-keyshortcuts="f" data-testid="bp-fit-all" onClick={() => cameraRef.current?.fitAll()} />}
          >
            <Maximize aria-hidden />
            Fit
          </TooltipTrigger>
          <TooltipContent>Fit everything (f)</TooltipContent>
        </Tooltip>
        <Button
          size="sm"
          variant="primary"
          className="h-7"
          data-testid="bp-trace-chain"
          busy={tracing}
          disabled={tracing || (spine.length === 0 && !focus)}
          disabledReason={tracing ? 'Tracing' : spine.length === 0 && !focus ? 'Nothing to trace yet' : undefined}
          onClick={traceChain}
        >
          <Play aria-hidden />
          Trace the chain
        </Button>
      </div>
      <div className="bp-chrome bp-legend" data-chrome="" data-layout="blueprint.legend" data-testid="bp-legend">
        <ScrollArea orientation="horizontal" className="h-6" edges={false}>
          <div className="bp-legend-row">
            {KINDS.filter((k) => (model.counts[k] ?? 0) > 0).map((k) => (
              <Chip
                key={k}
                size="compact"
                pressed={!hidden.has(k)}
                onPressedChange={() => toggleKind(k)}
                count={model.counts[k] ?? 0}
                data-kind-chip={k}
                aria-label={`${hidden.has(k) ? 'Show' : 'Hide'} ${KIND_PLURAL[k]}`}
                style={{ '--c': `var(--bp-k-${k})` } as React.CSSProperties}
              >
                <span className="bp-kdot" aria-hidden />
                {KIND_PLURAL[k]}
              </Chip>
            ))}
            <Separator orientation="vertical" className="mx-1 h-4 flex-none" />
            {STATUSES.filter((s) => statuses.has(s) || model.payload.nodes.some((n) => n.status === s)).map((s) => (
              <Chip
                key={s}
                size="compact"
                pressed={statuses.has(s)}
                onPressedChange={() =>
                  setStatuses((cur) => {
                    const n = new Set(cur);
                    if (n.has(s)) n.delete(s);
                    else n.add(s);
                    return n;
                  })
                }
                data-status-chip={s}
                style={{ '--c': `var(--bp-${s})` } as React.CSSProperties}
              >
                <span className="bp-kdot" aria-hidden />
                {statusLabel('', s)}
              </Chip>
            ))}
          </div>
        </ScrollArea>
        <span className="bp-legend-fade" aria-hidden />
      </div>
      {path.length > 0 ? (
        <Breadcrumb className="bp-chrome bp-path" data-chrome="" data-testid="bp-path">
          <BreadcrumbList>
            {path.map((s, i) => (
              <React.Fragment key={s.id}>
                {i > 0 ? <BreadcrumbSeparator /> : null}
                <BreadcrumbItem>
                  {i === path.length - 1 ? (
                    <BreadcrumbPage>{s.label}</BreadcrumbPage>
                  ) : (
                    <BreadcrumbLink
                      href={`#${s.id}`}
                      data-path-step={s.id}
                      onClick={(e) => {
                        e.preventDefault();
                        focusAndFly(s.id);
                      }}
                    >
                      {s.label}
                    </BreadcrumbLink>
                  )}
                </BreadcrumbItem>
              </React.Fragment>
            ))}
          </BreadcrumbList>
        </Breadcrumb>
      ) : null}
      <NodeHover model={model} hover={hover} />
      {fresh ? (
        <Card padding="sm" className="bp-chrome bp-float" data-chrome="" data-testid="bp-empty">
          <Empty>
            <EmptyHeader>
              <EmptyTitle>Nothing added yet</EmptyTitle>
              <EmptyDescription>Your agents, skills and computers appear here as you add them.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="outline" render={<Link to="/agents" />}>
                  Agents
                </Button>
                <Button size="sm" variant="outline" render={<Link to="/skills" />}>
                  Skills
                </Button>
                <Button size="sm" variant="outline" render={<Link to="/compute" />}>
                  Compute
                </Button>
              </div>
            </EmptyContent>
          </Empty>
        </Card>
      ) : null}
      {showInspector ? (
        <div className="bp-chrome bp-inspector" data-chrome="" data-layout="blueprint.inspector">
          <Inspector id={focus!} onFocus={focusAndFly} onTrace={() => cameraRef.current?.trace(path.map((s) => s.id))} onClose={() => setInspector(false)} />
        </div>
      ) : null}
      <div className="bp-chrome bp-ask" data-chrome="" data-layout="blueprint.ask">
        <AskBar scopeId={focus} scopeKind={kind} scopeName={scopeName(model, focus)} />
      </div>
      <ScreenReaderTable model={model} nodes={drawnNodes} onFocus={focusStable} />
    </Shell>
  );
}

/** The hover card (§3.3): name, kind, status, one fact. */
function NodeHover({ model, hover }: { model: Model; hover: HoverStore }) {
  noteRender('hover');
  const id = useHovered(hover);
  const rect = React.useMemo(
    () => (id ? (document.querySelector(`[data-node="${CSS.escape(id)}"], [data-clone-node="${CSS.escape(id)}"]`)?.getBoundingClientRect() ?? null) : null),
    [id],
  );
  const n = id ? model.nodes.get(id) : undefined;
  if (!n || !rect) return null;
  const fact = Object.entries(factsOf(n))[0];
  return (
    <HoverCard open>
      <HoverCardTrigger
        render={
          <span
            aria-hidden
            className="pointer-events-none fixed"
            style={{
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            }}
          />
        }
      />
      <HoverCardContent side="top" data-testid="bp-hover" className="w-64">
        <div className="flex flex-col gap-1">
          <strong className="text-g-ink">{n.label}</strong>
          <Muted>{KIND_LABEL[n.kind] ?? n.kind}</Muted>
          <div>
            <Badge tone={statusTone(n.status)} dot>
              {statusLabel(n.kind, n.status)}
            </Badge>
          </div>
          {fact ? (
            <Muted>
              {fact[0]}: {fact[1]}
            </Muted>
          ) : str(n.data, 'sub') ? (
            <Muted>{str(n.data, 'sub')}</Muted>
          ) : null}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

/** Every visible node, for screen readers and the keyboard (§3.3): Tab moves through it, Enter focuses on the canvas. */
const ScreenReaderTable = React.memo(function ScreenReaderTable({ model, nodes, onFocus }: { model: Model; nodes: BlueprintGraph['nodes']; onFocus: (id: string) => void }) {
  const agents = useQuery(agentsQuery);
  const known = React.useMemo(() => new Map((agents.data ?? []).map((a) => [a.id, a])), [agents.data]);
  return (
    <div className="bp-sr" data-testid="bp-sr-table">
      <Table>
        <TableCaption>Every component drawn in the Blueprint</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Kind</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Group</TableHead>
            <TableHead>Machine</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {nodes.map((n) => {
            const path = pathOf(model, n.id);
            const machine = path.find((s) => s.kind === 'computer' && s.id !== n.id)?.label ?? (n.kind === 'computer' ? n.label : '');
            const group = path
              .filter((s) => s.kind === 'group')
              .map((s) => s.label)
              .join(' > ');
            return (
              <TableRow
                key={n.id}
                data-sr-node={n.id}
                data-agent-id={n.kind === 'agent' ? n.id.replace(/^agent:/, '') : undefined}
                data-agent-avatar={n.kind === 'agent' ? resolveAvatar(bpAgent(n.id, n.label, n.data, known)).character : undefined}
                tabIndex={0}
                aria-label={`${n.label}: press Enter to focus it on the canvas`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onFocus(n.id);
                }}
                onClick={() => onFocus(n.id)}
              >
                <TableCell>{n.label}</TableCell>
                <TableCell>{KIND_LABEL[n.kind] ?? n.kind}</TableCell>
                <TableCell>{statusLabel(n.kind, n.status)}</TableCell>
                <TableCell>{group}</TableCell>
                <TableCell>{machine}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
});
