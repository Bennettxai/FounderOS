import { ChevronLeft, ChevronRight, Map as MapIcon, Minus, Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { oneLine } from '../../shared/activity';
import { MapButton } from './Orbit';
import { adjacentSection, atlasCamera, atlasFlight, atlasHit, atlasLabels, atlasLight, atlasPan, atlasSections, atlasZoom,
  flightMs, frameSection, groundOffset, projectPoint, terrain, wheelFactor, type Camera, type MemoryItem, type MemoryLayout, type Section } from './memory-atlas';

const button = 'inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-input px-2 text-[#b0bfd4] hover:bg-white/10 hover:text-white focus-visible:outline-1 aria-pressed:bg-white/10 aria-pressed:text-white';

function point(svg: SVGSVGElement, e: { clientX: number; clientY: number }) {
  // Invert the letterboxing and any scale applied by Build.
  return new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM()?.inverse());
}

type Positions = Map<MemoryItem, ReturnType<typeof projectPoint>>;

/** A horizontal grid follows the ground rather than the window. Fade between scales when zooming. */
function drawGround(c: CanvasRenderingContext2D, v: Camera) {
  const lo = groundOffset({x:0,y:0},v.flat), hi = groundOffset({x:1080,y:640},v.flat);
  const far = v.y + lo.y/v.k, near = v.y + hi.y/v.k;
  const left = v.x + lo.x/v.k, right = v.x - lo.x/v.k;
  c.strokeStyle = '#abb7c2';
  for (let step = 128; step >= 2; step /= 2) {
    const opacity = Math.exp(-2 * Math.log2(step*v.k/76)**2);
    if (opacity < .025) continue;
    const x0 = Math.ceil(left/step)*step, y0 = Math.ceil(far/step)*step;
    c.globalAlpha = opacity * .085;
    c.lineWidth = .75;
    c.beginPath();
    for (let x = x0; x < right; x += step) {
      c.moveTo(projectPoint({x,y:far},v).x,0);
      c.lineTo(projectPoint({x,y:near},v).x,640);
    }
    for (let y = y0; y < near; y += step) {
      const row = projectPoint({x:v.x,y},v).y;
      c.moveTo(0,row);
      c.lineTo(1080,row);
    }
    c.stroke();
  }
  c.globalAlpha = 1;
}

function draw(canvas: HTMLCanvasElement, graph: MemoryLayout, camera: Camera, points: Positions, contours: number[],
  matched: Set<MemoryItem>, focus?: MemoryItem, area?: Section) {
  const c = canvas.getContext('2d');
  if (!c) return;
  c.setTransform(2, 0, 0, 2, 0, 0);
  c.clearRect(0, 0, 1080, 640);
  drawGround(c, camera);
  const transit = atlasLight(camera);
  for (const group of graph.clouds) {
    const outside = area && (group.workspace !== area.workspace || (area.folder && group.name !== area.folder));
    if (outside && !transit) continue;
    const { x, y, scale } = projectPoint(group, camera);
    const w = Math.max(14, group.rx) * camera.k * scale * .9;
    const h = Math.max(14, group.ry) * camera.k * scale * .78;
    if (x + 1.7 * w < 0 || x - 1.7 * w > 1080 || y + 1.7 * h < 0 || y - 1.7 * h > 640) continue;
    c.save();
    c.translate(x, y);
    c.scale(w, h);
    const haze = c.createRadialGradient(0, 0, 0, 0, 0, 1.7);
    haze.addColorStop(0, group.color + '43');
    haze.addColorStop(.5, group.color + '1c');
    haze.addColorStop(1, group.color + '00');
    c.globalAlpha = Math.min(1, group.count / 20) * (outside ? transit * .16 : focus ? .12 : .24);
    c.fillStyle = haze;
    c.fillRect(-1.7, -1.7, 3.4, 3.4);
    c.restore();
  }
  const near = new Set<MemoryItem>();
  if (contours.length) {
    c.beginPath();
    for (let i = 0; i < contours.length; i += 4) {
      c.moveTo(contours[i]!, contours[i+1]!);
      c.lineTo(contours[i+2]!, contours[i+3]!);
    }
    c.globalAlpha = focus ? .05 : area ? .18 : .12;
    c.strokeStyle = area?.color ?? '#b0becb';
    c.lineWidth = .75;
    c.stroke();
  }
  c.globalAlpha = 1;
  function lines(links: MemoryLayout['edges'], color: string, width: number) {
    if (!c) return;
    c.beginPath();
    c.strokeStyle = color;
    c.lineWidth = width;
    for (const link of links) {
      const a = points.get(link.source)!, b = points.get(link.target)!;
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
    }
    c.stroke();
  }
  const dense = points.size > 160;
  const filtering = matched.size < points.size;
  const links = focus ? graph.edges.filter(e => e.source === focus || e.target === focus) : [];
  for (const e of links) near.add(e.source === focus ? e.target : e.source);
  lines(graph.overview, focus || filtering ? '#b4cceb07' : dense ? '#b4cceb12' : '#b4cceb4f', dense ? .52 : 1);
  if (focus) lines(links, focus.color + (links.length > 50 ? '58' : 'ad'), 1);
  for (const [node, { x, y, scale }] of points) {
    if (x < -20 || y < -20 || x > 1100 || y > 660) continue;
    const spot = focus === node;
    const bright = spot || near.has(node) || (!focus && filtering && matched.has(node));
    const size = dense ? .8 + Math.min(2.3, Math.log1p(node.degree) * .41) : 3.8 + Math.min(4, Math.sqrt(node.degree));
    const r = size * scale * Math.min(2.1, Math.sqrt(camera.k)) + (spot || near.has(node) ? 1.6 : bright ? .8 : 0);
    const dim = !bright && (filtering || !!focus);
    c.globalAlpha = dim ? .12 + .7 * atlasLight(camera, node.id) : Math.min(1, scale);
    c.fillStyle = node.color;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
    if (spot || near.has(node) || (node.degree > 10 && !dim)) {
      c.fillStyle = '#f0f8ff';
      c.beginPath();
      c.arc(x, y, r * .56, 0, Math.PI * 2);
      c.fill();
    }
  }
  c.globalAlpha = 1;
}

function useCamera(section: Section | undefined, local: boolean) {
  const reduced = useReducedMotion();
  const [flat, setFlat] = useState(false);
  const target = useMemo(() => frameSection(section, flat), [section, flat]);
  const [view, setView] = useState(target);
  const [nearby, setNearby] = useState(atlasCamera);
  const flying = !local && view.progress !== undefined;
  const frame = useRef(0);
  const manual = useRef(false);
  const key = JSON.stringify([section?.workspace, section?.folder]);
  const previous = useRef(key);

  const move = useCallback((update: (camera: Camera) => Camera) => {
    // Stop tracking the route on input, but let nodes finish separating.
    manual.current = true;
    if (local) setNearby(update);
    else setView(update);
  }, [local]);

  useLayoutEffect(() => {
    if (local) return;
    const changed = previous.current !== key;
    previous.current = key;
    if (!changed || reduced) {
      // A source refresh must not take the user back to the start of their pan.
      const next = !changed && view.flat === flat && !flying ? { ...view, spread: target.spread } : target;
      setView(next);
      return;
    }
    manual.current = false;
    const from = { ...view, progress: 0 };
    setView(from);
    const start = performance.now();
    const tick = (now: number) => {
      const t = (now-start) / flightMs;
      const next = atlasFlight(from, target, t);
      if (manual.current) setView(v => ({ ...v, spread: next.spread, progress: next.progress }));
      else setView(next);
      if (t < 1) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [target, key, reduced, local, flat]);

  return {
    view: local ? nearby : view, flying, reduced, move,
    fit: () => {
      cancelAnimationFrame(frame.current);
      move(v => local ? { ...atlasCamera, flat: v.flat } : target);
    },
    toggleFlat: () => local ? move(v => ({ ...v, flat: !v.flat })) : setFlat(!flat),
    percent: Math.round((local ? nearby.k : view.k / target.k) * 100),
  };
}

export function MemoryViewport({ graph, local, workspace, folder, focus, matched, hover, pick, choose }: {
  graph: MemoryLayout; local: boolean; workspace: string; folder: string; focus?: MemoryItem; matched: Set<MemoryItem>;
  hover(id: string): void; pick(id: string): void; choose(workspace: string, folder?: string): void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ start: DOMPoint; moved: boolean } | null>(null);
  const sections = useMemo(() => local ? [] : atlasSections(graph.nodes), [graph, local]);
  const region = sections.find(s => s.name === workspace);
  const only = region ?? (sections.length === 1 ? sections[0] : undefined);
  const byWorkspace = useMemo(() => new Map(sections.map(s => [s.name, atlasSections(s.nodes, s.name)])), [sections]);
  const topics = byWorkspace.get(only?.name ?? '') ?? [];
  const section = topics.find(t => t.name === folder) ?? region;
  const siblings = section?.folder || sections.length === 1 ? topics : sections;
  const index = section ? siblings.indexOf(section) : -1;
  const [preview, setPreview] = useState<Section>();
  const { view, flying, reduced, fit, move, percent, toggleFlat } = useCamera(section, local);
  const zoom = (factor: number) => move(v => atlasZoom(v, factor));
  const points = useMemo(() => new Map(graph.nodes.map(n => [n, projectPoint(n, view)])), [graph, view]);
  const labels = useMemo(() => flying ? [] : atlasLabels(graph, view, section, topics, matched),
    [graph, view, section, topics, matched, flying]);
  const dense = graph.nodes.length > 160;
  const highlighted = useMemo(() => preview ? new Set(preview.nodes.filter(n => matched.has(n))) : matched, [preview, matched]);
  const contours = useMemo(() => dense ? terrain(Array.from(highlighted, n => points.get(n)!)) : [], [points, dense, highlighted]);
  const hit = (p: DOMPoint) => atlasHit(p, points, matched, section?.folder ? [] : region ? topics : sections, section);
  const show = (next?: Section, id = '') => { setPreview(next); hover(id); };
  const visit = (next?: Section) => {
    show();
    svg.current?.focus({ preventScroll:true });
    if (next === section) fit();
    choose(next?.workspace ?? '', next?.folder);
  };
  const step = (direction: 1 | -1) => visit(adjacentSection(siblings, section, direction));
  useLayoutEffect(() => { setPreview(undefined); }, [graph, section]);
  useLayoutEffect(() => {
    draw(canvas.current!, graph, view, points, contours, highlighted, focus, preview ?? section);
  }, [graph, points, contours, view, focus, highlighted, preview, section]);
  useEffect(() => {
    const el = svg.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      const at = point(el, e);
      move(v => atlasZoom(v, wheelFactor(delta, e.ctrlKey || e.metaKey), at));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [move]);
  const hot = focus && points.get(focus);
  const selected = section?.name ?? '';
  const destination = flying && projectPoint(section ?? atlasCamera, view);
  const name = oneLine(selected || 'Overview', 26);
  const half = 14 + name.length * 4.5;
  return <div className="@container/atlas relative min-h-0 flex-1 overflow-hidden" data-memory-atlas data-memory-hover={preview?.name}
    data-memory-section={selected} data-spread={view.spread?.size ?? 0} data-flight={flying ? 'moving' : 'idle'}>
    <canvas ref={canvas} width="2160" height="1280" aria-hidden className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
    <svg ref={svg} className={'memory-graph absolute inset-0 h-full w-full touch-none outline-none active:cursor-grabbing focus-visible:glass-focus ' +
      (preview || hot ? 'cursor-pointer' : 'cursor-grab')}
      role="group" aria-label="Company Brain aerial map" viewBox="0 0 1080 640" tabIndex={0}
      data-memory-zoom={percent} data-memory-elevation={view.flat ? 90 : 45} data-static={reduced || undefined}
      data-ground={[view.x,view.y,view.k].map(v => v.toFixed(3)).join(',')} onMouseLeave={() => show()}
      onKeyDown={e => {
        const distance = e.shiftKey ? 110 : 44;
        const pan = (x:number,y:number) => move(v => atlasPan(v, {x:540,y:320}, {x:540+x, y:320+y}));
        if (e.key === '+' || e.key === '=') zoom(1.25);
        else if (e.key === '-') zoom(.8);
        else if (e.key === '0') fit();
        else if (e.key === 'Home' && !local) visit();
        else if (e.key === 'ArrowLeft') pan(-distance,0);
        else if (e.key === 'ArrowRight') pan(distance,0);
        else if (e.key === 'ArrowUp') pan(0,-distance);
        else if (e.key === 'ArrowDown') pan(0,distance);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={e => {
        if (e.button !== 0 || e.target !== e.currentTarget) return;
        if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { start: point(e.currentTarget, e), moved: false };
      }}
      onPointerMove={e => {
        const d = drag.current, p = point(e.currentTarget, e);
        if (!d) {
          if (!flying && e.target === e.currentTarget) {
            const item = hit(p);
            show(item.section, item.node?.id);
          }
          return;
        }
        if (!d.moved && Math.hypot(p.x-d.start.x,p.y-d.start.y) < 4) return;
        d.moved = true;
        show();
        const start = d.start;
        move(v => atlasPan(v, start, p));
        d.start = p;
      }}
      onPointerUp={e => {
        if (drag.current && !drag.current.moved && !flying) {
          const item = hit(point(e.currentTarget, e));
          if (item.section) visit(item.section);
          else pick(item.node?.id ?? '');
        }
        drag.current = null;
      }}
      onPointerCancel={() => { drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }}>
      {destination && <g key={selected} data-memory-tracking aria-hidden pointerEvents="none"
        color={section?.color ?? '#9fc6ff'} style={{animation: `atlas-track ${flightMs}ms both`}}
        transform={`translate(${Math.max(half+8,Math.min(1072-half,destination.x))},${Math.max(70,Math.min(555,destination.y))})`}>
        <circle r="4" fill="currentColor" />
        <line y1="-4" y2="-26" stroke="currentColor" />
        <rect x={-half} y="-50" width={half*2} height="24" rx="6" fill="#191e24" stroke="currentColor" />
        <text y="-38" textAnchor="middle" dominantBaseline="central" fill="#eff6ff" fontSize="14" fontWeight="600">{name}</text>
      </g>}
      {!flying && (section?.nodes ?? graph.nodes).length <= 160 && (section?.nodes ?? graph.nodes).map(n => {
        if (!matched.has(n)) return null;
        const p = points.get(n)!;
        const area = !section && sections.length > 1 ? sections.find(s => s.name === n.workspace) : undefined;
        return <g key={n.id} data-memory-node={n.id} transform={'translate(' + p.x + ' ' + p.y + ')'}
          onMouseEnter={() => show(area, area ? '' : n.id)} onMouseLeave={() => show()}
          onFocus={() => show(area, area ? '' : n.id)} onBlur={() => show()}>
          <MapButton label={n.title + ' · ' + n.workspace} onClick={() => area ? visit(area) : pick(n.id)}>
            <circle r="10" fill="transparent" />
          </MapButton>
        </g>;
      })}
      {!flying && !section && !dense && (view.k >= 1.55 ? graph.detailLabels : graph.labels).map(({ node, text, x, y }) => {
        const p = points.get(node)!;
        return <text key={node.id} data-memory-label={node.id} x={p.x + x - node.x} y={p.y + y - node.y}
          textAnchor="middle" dominantBaseline="central" className="cursor-pointer"
          onMouseEnter={() => show(undefined, node.id)} onMouseLeave={() => show()} onClick={() => pick(node.id)}
          fontSize="14" fill="#ecf2fa" opacity={matched.has(node) ? 1 : .2}
          stroke="#161a1f" strokeWidth="5" strokeLinejoin="round" paintOrder="stroke">{text}</text>;
      })}
      {section && <g pointerEvents="none" aria-hidden>
        {labels.map(l => <line key={l.nodeId ?? l.folder}
          x1={l.anchor.x} y1={l.anchor.y} x2={l.x} y2={l.y} stroke={l.color} strokeWidth=".85" opacity=".5" />)}
      </g>}
      {labels.map(l => {
        if (l.nodeId) return <MapButton key={l.nodeId} data-memory-label={l.nodeId} label={'Open ' + l.text}
          onClick={() => pick(l.nodeId!)}>
          <text x={l.x} y={l.y} textAnchor="middle" dominantBaseline="central" fontSize="12" fill="#ecf2fa"
            onMouseEnter={() => show(undefined, l.nodeId)} onMouseLeave={() => show()}
            stroke="#161a1f" strokeWidth="4" strokeLinejoin="round" paintOrder="stroke">{l.text}</text>
        </MapButton>;
        const area = l.folder ? byWorkspace.get(l.workspace)?.find(t => t.name === l.folder) : sections.find(s => s.name === l.workspace);
        const lit = !!preview && preview === area;
        return <g key={l.workspace + ':' + (l.folder ?? '')}
          onMouseEnter={() => show(area)} onMouseLeave={() => show()} onFocus={() => show(area)} onBlur={() => show()}>
          <MapButton label={'Explore ' + l.text} data-memory-workspace={l.folder ? undefined : l.workspace}
            data-memory-folder={l.folder} onClick={() => visit(area)}>
            <rect x={l.x - l.w / 2} y={l.y - 11} width={l.w} height="22" rx="6" fill={lit ? '#303b46' : '#171b20'}
              fillOpacity=".94" stroke={l.color} strokeOpacity={lit ? 1 : l.folder ? .16 : .36} />
            <text x={l.x} y={l.y} textAnchor="middle" dominantBaseline="central" fontSize={l.folder ? 12 : 14}
              fontWeight={l.folder ? 450 : 600} letterSpacing=".3" fill={l.folder ? l.color : '#eff6ff'}>{l.text}</text>
          </MapButton>
        </g>;
      })}
      {hot && <circle cx={hot.x} cy={hot.y} r="11" fill="none" stroke="white" strokeOpacity=".8" pointerEvents="none" />}
    </svg>
    {preview && !focus && <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-4">
      <div className="atlas-tools pointer-events-none max-w-full flex-nowrap items-center gap-2 px-3 py-1.5">
        <span className="size-2 shrink-0 rounded-full" style={{backgroundColor:preview.color}} />
        <strong className="truncate font-medium text-[#ecf2fa]">{preview.name}</strong>
        <span className="shrink-0 tabular-nums text-[#adbed4]">{preview.nodes.length.toLocaleString()} {preview.nodes.length === 1 ? 'item' : 'items'}</span>
      </div>
    </div>}
    <div className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center justify-between gap-1 text-cap @max-[560px]/atlas:flex-wrap">
      <div role="group" aria-label="Map view" className="atlas-tools shrink-0">
        <button type="button" data-memory-overview aria-label="Overview" title="Return to aerial overview (Home)"
          className={button} onClick={() => visit()}><MapIcon className="size-3.5" /><span className="hidden @[310px]/atlas:inline">Overview</span></button>
        <button type="button" aria-label="Flat projection" aria-pressed={view.flat} title="Switch between overhead and aerial"
          className={button} onClick={toggleFlat}>{view.flat ? '2D' : '3D'}</button>
      </div>
      {!local && (section || siblings.length > 1) && <div role="group" aria-label="Explore sections"
        className="atlas-tools min-w-0 flex-nowrap items-center justify-center @max-[560px]/atlas:order-first @max-[560px]/atlas:basis-full">
        {siblings.length > 1 && <button type="button" aria-label="Previous section" title={'Previous · ' + adjacentSection(siblings,section,-1)?.name}
          className={button} onClick={() => step(-1)}><ChevronLeft className="size-4" /></button>}
        {section?.folder && <button type="button" aria-label={'Back to ' + workspace} title={'Back to ' + workspace}
          className={button + ' min-w-0 max-w-36 !shrink'} onClick={() => visit(region)}>
          <span className="truncate">{workspace}</span><span aria-hidden>/</span>
        </button>}
        {(!section?.folder || topics.length < 2) && <span aria-live="polite" className="truncate px-1.5 font-medium text-[#ecf2fa]">{selected || 'Sections'}</span>}
        {index >= 0 && <span className="hidden shrink-0 pe-1.5 tabular-nums text-[#9db0ca] @[700px]/atlas:inline">
          {index + 1} / {siblings.length}
        </span>}
        {only && topics.length > 1 && <select aria-label="Jump to topic" value={folder}
          className="h-7 min-w-0 max-w-40 cursor-pointer truncate rounded-input bg-white/5 px-1.5 text-[#ecf2fa] hover:bg-white/10 focus-visible:outline-1"
          onChange={e => visit(topics.find(t => t.folder === e.target.value) ?? region)}>
          <option value="">Topics ({topics.length})</option>
          {topics.map(t => <option key={t.folder} value={t.folder}>{t.name} ({t.nodes.length})</option>)}
        </select>}
        {siblings.length > 1 && <button type="button" aria-label="Next section" title={'Next · ' + adjacentSection(siblings,section,1)?.name}
          className={button} onClick={() => step(1)}><ChevronRight className="size-4" /></button>}
      </div>}
      <div role="group" aria-label="Graph zoom" className="atlas-tools shrink-0">
        <button type="button" aria-label="Zoom out" title="Zoom out (-)" className={button} onClick={() => zoom(.8)}><Minus className="size-3.5" /></button>
        <button type="button" aria-label="Fit graph" title="Fit graph (0)" className={button + ' w-14 tabular-nums'} onClick={fit}>{percent}%</button>
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" className={button} onClick={() => zoom(1.25)}><Plus className="size-3.5" /></button>
      </div>
    </div>
  </div>;
}
