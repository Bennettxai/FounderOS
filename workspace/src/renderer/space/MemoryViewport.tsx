import { ArrowLeft, ChevronLeft, ChevronRight, Hand, Orbit, Map as MapIcon, Minus, Pause, Play, Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { oneLine } from '../../shared/activity';
import { CONDUCTOR_ID } from '../../shared/org';
import { GlassAgent } from './GlassAgent';
import { MapButton } from './Orbit';
import { adjacentSection, advanceOrbit, atlasCamera, atlasFlight, atlasHit, atlasLabels, atlasLight, atlasPan, atlasSections, atlasZoom, easeView,
  flightMs, frameSection, groundOffset, anchorLabels, orbitBy, ratio, projectPoint, terrain, wheelFactor, type Camera, type MemoryItem, type MemoryLayout, type Section } from './memory-atlas';

const button = 'inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-input px-2 text-g-muted hover:bg-g-card-2 hover:text-g-ink focus-visible:glass-focus aria-pressed:bg-g-card-2 aria-pressed:text-g-ink';

function point(svg: SVGSVGElement, e: { clientX: number; clientY: number }) {
  // Invert the letterboxing and any scale applied by Build.
  return new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM()?.inverse());
}

type Positions = Map<MemoryItem, ReturnType<typeof projectPoint>>;

// Sector boundaries and hit areas share the graph's world coordinates.
function onTable(angle:number, r:number) {
  return {x:540+r*Math.cos(angle),y:320+r*Math.sin(angle)/ratio};
}

function drawGround(c:CanvasRenderingContext2D, v:Camera, graph:MemoryLayout, ink:string, blue:string, area?:Section) {
  c.save();
  c.strokeStyle=ink;
  c.lineWidth=.85;
  const line=(x:number,y:number,start=false)=>{
    const p=projectPoint({x:540+x,y:320+y/ratio},v);
    if (start) c.moveTo(p.x,p.y); else c.lineTo(p.x,p.y);
  };
  const zoom=Math.log2(v.k), grid=64 / 2**Math.floor(zoom);
  for (const step of [grid,grid/2]) {
    const blend=zoom-Math.floor(zoom);
    c.globalAlpha=.12*(step===grid ? 1-blend : blend);
    if (!c.globalAlpha) continue;
    c.beginPath();
    for (let a=-Math.floor(510/step)*step;a<510;a+=step) {
      const b=Math.sqrt(510**2-a**2);
      line(a,-b,true);line(a,b);line(-b,a,true);line(b,a);
    }
    c.stroke();
  }
  c.globalAlpha=.32;
  c.beginPath();
  for (let x=-448;x<=448;x+=64) for (let y=-448;y<=448;y+=64) {
    if (x*x+y*y>500**2) continue;
    const p=projectPoint({x:540+x,y:320+y/ratio},v);
    const arm=Math.min(3,p.scale*v.k*1.6);
    c.moveTo(p.x-arm,p.y); c.lineTo(p.x+arm,p.y);
    c.moveTo(p.x,p.y-arm); c.lineTo(p.x,p.y+arm);
  }
  c.stroke();
  c.globalAlpha=.16;
  c.beginPath();
  for (let i=0;i<=144;i++) {
    const theta=i*Math.PI/72;
    line(Math.cos(theta)*510,Math.sin(theta)*510,i===0);
  }
  c.stroke();
  for (const sector of graph.clusters) {
    const highlighted=sector.name===area?.workspace;
    c.globalAlpha=highlighted ? .94 : .48;
    c.lineWidth=highlighted ? 3 : 1.6;
    c.strokeStyle=highlighted ? blue : sector.color;
    c.beginPath();
    const steps=Math.ceil((sector.to-sector.from)*36);
    for (let i=0;i<=steps;i++) {
      const p=projectPoint(onTable(sector.from+(sector.to-sector.from)*i/steps,505),v);
      if (i===0) c.moveTo(p.x,p.y); else c.lineTo(p.x,p.y);
    }
    c.stroke();
  }
  c.restore();
}

function draw(canvas: HTMLCanvasElement, graph: MemoryLayout, camera: Camera, points: Positions, contours: number[],
  matched: Set<MemoryItem>, focus?: MemoryItem, area?: Section) {
  const c = canvas.getContext('2d');
  if (!c) return;
  c.setTransform(2, 0, 0, 2, 0, 0);
  c.clearRect(0, 0, 1080, 640);
  const style = getComputedStyle(canvas);
  const blue = style.color, ink = style.getPropertyValue('--g-ink'), muted = style.getPropertyValue('--g-muted');
  drawGround(c,camera,graph,ink,blue,area);
  const near = new Set<MemoryItem>();
  if (contours.length) {
    c.beginPath();
    for (let i = 0; i < contours.length; i += 4) {
      c.moveTo(contours[i]!, contours[i+1]!);
      c.lineTo(contours[i+2]!, contours[i+3]!);
    }
    c.globalAlpha = focus ? .05 : area ? .18 : .12;
    c.strokeStyle = area?.color ?? muted;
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
      if (!focus && filtering && (!matched.has(link.source) || !matched.has(link.target))) continue;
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
  c.globalAlpha = focus ? .05 : !dense ? .42 : matched.size > 800 ? .1 : .21;
  lines(graph.overview, muted, dense ? .75 : 1);
  if (focus) {
    c.globalAlpha = links.length > 50 ? .48 : .84;
    lines(links, blue, 1.3);
  }
  for (const [node, { x, y, scale }] of points) {
    if (x < -20 || y < -20 || x > 1100 || y > 660) continue;
    const spot = focus === node;
    const bright = spot || near.has(node) || (!focus && filtering && matched.has(node));
    const size = dense ? 1.18 + Math.min(2.4, Math.log1p(node.degree) * .41) : 3.8 + Math.min(4, Math.sqrt(node.degree));
    const r = size * scale * Math.min(2.1, Math.sqrt(camera.k)) + (spot || near.has(node) ? 1.6 : bright ? .8 : 0);
    const dim = !bright && (filtering || !!focus);
    c.globalAlpha = dim ? .12 + .7 * atlasLight(camera, node.id) : Math.min(1, scale);
    c.fillStyle = spot || (bright && !area && !focus) ? blue : !bright && node.degree < 2 ? muted : node.color;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
    if (spot || near.has(node) || (node.degree > 10 && !dim)) {
      c.fillStyle = ink;
      c.beginPath();
      c.arc(x, y, r * .56, 0, Math.PI * 2);
      c.fill();
    }
  }
  c.globalAlpha = 1;
}

function useCamera(section: Section | undefined, local: boolean, active: boolean, automatic: boolean) {
  const reduced = useReducedMotion();
  const [visible, setVisible] = useState(true);
  const [paused, setPaused] = useState(false);
  const [easing, setEasing] = useState(false);
  useEffect(() => {
    const sync = () => setVisible(!document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  const live = active && visible;
  const target = useMemo(() => frameSection(section), [section]);
  const [view, setView] = useState(target);
  const [nearby, setNearby] = useState(atlasCamera);
  const flying = !local && view.progress !== undefined;
  const frame = useRef(0);
  const manual = useRef(false);
  const position = useRef(target);
  const goal = useRef<Camera | null>(null);
  useLayoutEffect(() => { position.current = local ? nearby : view; }, [view, nearby, local]);
  const key = JSON.stringify([section?.workspace, section?.folder]);
  const previous = useRef(key);

  const move = useCallback((update: (camera: Camera) => Camera) => {
    if (!section && !local) setPaused(true);
    manual.current = true;
    goal.current = update(goal.current ?? position.current);
    setEasing(true);
  }, [local, section]);

  useLayoutEffect(() => {
    goal.current = null;
    setEasing(false);
    if (local) return;
    const changed = previous.current !== key;
    previous.current = key;
    if (!changed || reduced || !live) {
      // A source refresh must not take the user back to the start of their pan.
      const next = !changed && !flying ? { ...view, spread: target.spread } : target;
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
  }, [target, key, reduced, local, live]);

  const rotating = live && automatic && !local && !section && !paused && !reduced && !flying && !easing;
  useLayoutEffect(() => {
    if (!rotating && !easing) return;
    let last = performance.now(), id = 0;
    const tick = (now: number) => {
      const elapsed = now - last;
      if (easing) {
        if (!goal.current) return;
        const next = reduced || !live ? goal.current : easeView(position.current, goal.current, elapsed);
        // Input takes over the camera while any incoming section continues to open.
        if (local) setNearby(next);
        else setView(v => ({...next, spread:v.spread, progress:v.progress}));
        if (next === goal.current) {
          goal.current = null;
          setEasing(false);
          return;
        }
        last = now;
      } else if (elapsed >= 1000/30 - 1 && !document.hidden) {
        setView(v => advanceOrbit(v, elapsed));
        last = now;
      }
      id = requestAnimationFrame(tick);
    };
    if (reduced || !live) tick(last);
    else id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [rotating, easing, live, local, reduced]);

  return {
    view: local ? nearby : view, flying, reduced, move, live, rotating, paused, easing,
    toggle: () => {
      if (paused) move(v => ({...v, x:target.x, y:target.y}));
      setPaused(!paused);
    },
    fit: () => {
      cancelAnimationFrame(frame.current);
      if (flying) setView(v => ({...v, progress:undefined, spread:target.spread}));
      move(v => local ? { ...atlasCamera, flat: v.flat } : target);
    },
    percent: Math.round((local ? nearby.k : view.k / target.k) * 100),
  };
}

export function MemoryViewport({ graph, active=true, automatic=true, local, workspace, folder, focus, matched, resultIds, hover, pick, choose, ask, back }: {
  graph: MemoryLayout; local: boolean; workspace: string; folder: string; focus?: MemoryItem; matched: Set<MemoryItem>;
  active?: boolean; automatic?: boolean; resultIds?: string[];
  ask():void; back():void; hover(id: string): void; pick(id: string): void; choose(workspace: string, folder?: string): void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pointer = useRef<DOMPoint | undefined>(undefined);
  const drag = useRef<{ start:DOMPoint; orbit:boolean } | null>(null);
  const moved = useRef(false);
  const [orbit,setOrbit]=useState(false);
  const [pinned,pin]=useState<ReturnType<typeof atlasLabels>>();
  const end = () => {
    if (drag.current && moved.current && !drag.current.orbit) pin(undefined);
    drag.current = null;
  };
  const sections = useMemo(() => local ? [] : atlasSections(graph.nodes), [graph, local]);
  const region = sections.find(s => s.name === workspace);
  const only = region ?? (sections.length === 1 ? sections[0] : undefined);
  const byWorkspace = useMemo(() => new Map(sections.map(s => [s.name, atlasSections(s.nodes, s.name)])), [sections]);
  const topics = byWorkspace.get(only?.name ?? '') ?? [];
  const section = topics.find(t => t.name === folder) ?? region;
  const siblings = section?.folder || sections.length === 1 ? topics : sections;
  const index = section ? siblings.indexOf(section) : -1;
  const [preview, setPreview] = useState<Section>();
  const { view, flying, reduced, fit, move, percent, live, rotating, easing, paused, toggle } = useCamera(section, local, active, automatic);
  const orbitLabel = paused ? 'Resume automatic orbit' : 'Pause automatic orbit';
  const pitch = Math.round(view.pitch ?? 27);
  const tilt = (pitch:number) => {pin(pinned ?? labels); move(v=>({...v,pitch}));};
  const zoom = (factor:number) => {pin(undefined);move(v=>atlasZoom(v,factor));};
  const points = useMemo(() => new Map(graph.nodes.map(n => [n, projectPoint(n, view)])), [graph, view]);
  const hub=projectPoint(atlasCamera,view);
  const overview=!section && !local;
  const labels=useMemo(()=>flying ? [] : pinned ? anchorLabels(pinned,view) : atlasLabels(graph,view,section,topics,matched),
    [graph,view,section,topics,matched,flying,pinned]);
  useLayoutEffect(() => {
    if (rotating && !pinned) pin(labels);
  }, [rotating, pinned, labels]);
  const dense = graph.nodes.length > 160;
  const filtering = overview && matched.size < graph.nodes.length;
  const results = useMemo(() => resultIds?.length ? graph.nodes.filter(n=>resultIds.includes(n.id)) : [], [graph, resultIds]);
  const highlighted = useMemo(() => preview ? new Set(preview.nodes.filter(n => matched.has(n))) : matched, [preview, matched]);
  const contours=useMemo(()=>dense && preview ? terrain(Array.from(highlighted,n=>points.get(n)!)) : [],[points,dense,highlighted,preview]);
  const hit=(p:DOMPoint)=>{
    if (overview) {
      const d=groundOffset(p,view);
      const x=view.x+d.x/view.k-540,y=(view.y+d.y/view.k-320)*ratio;
      if (Math.abs(Math.hypot(x,y)-505)*view.k<15) {
        const angle=(Math.atan2(y,x)+2*Math.PI)%(2*Math.PI);
        const sector=graph.clusters.find(s=>angle>=s.from && angle<=s.to);
        const area = sector && sections.find(a=>a.name===sector.name);
        if (area?.nodes.some(n=>matched.has(n))) return {section:area,node:undefined};
      }
    }
    return atlasHit(p,points,matched,section?.folder ? [] : region ? topics : sections,section);
  };
  const show = (next?: Section, id = '', at?: DOMPoint) => {
    pointer.current = at;
    setPreview(next);
    hover(id);
  };
  // A stationary pointer can cross sectors as the canvas moves beneath it.
  useLayoutEffect(() => {
    if (!live || !pointer.current || flying) return;
    const item = hit(pointer.current);
    if (item.section !== preview || item.node !== focus) show(item.section, item.node?.id, pointer.current);
  }, [view, live, flying]);
  const visit = (next?: Section) => {
    show();
    svg.current?.focus({ preventScroll:true });
    if (next === section) reset();
    choose(next?.workspace ?? '', next?.folder);
  };
  const step = (direction: 1 | -1) => visit(adjacentSection(siblings, section, direction));
  useLayoutEffect(()=>{ pointer.current=undefined; setPreview(undefined); pin(undefined); },[graph,section,matched]);
  const reset=()=>{pin(undefined);fit();};
  useLayoutEffect(() => {
    if (live) draw(canvas.current!, graph, view, points, contours, highlighted, focus, preview ?? section);
  }, [graph, points, contours, view, focus, highlighted, preview, section, live]);
  useEffect(() => {
    const el = svg.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      const at = point(el, e);
      pin(undefined);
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
    <canvas ref={canvas} width="2160" height="1280" aria-hidden style={{color:'var(--dashboard-blue)'}}
      className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
    <svg ref={svg} className={'memory-graph absolute inset-0 h-full w-full touch-none outline-none active:cursor-grabbing focus-visible:glass-focus ' +
      (preview || hot ? 'cursor-pointer' : 'cursor-grab')}
      role="group" aria-label="Company Brain tabletop map" viewBox="0 0 1080 640" tabIndex={0}
      aria-description="Arrow keys pan. Shift and arrow keys turn or tilt. Plus and minus zoom. Escape goes back."
      data-moving={rotating || easing || undefined} data-memory-zoom={percent} data-memory-elevation={pitch} data-bearing={Math.round(view.yaw ?? 0)} data-static={reduced || undefined}
      data-ground={[view.x,view.y,view.k].map(v => v.toFixed(3)).join(',')} onMouseLeave={() => show()}
      onKeyDown={e => {
        const distance=40;
        if (e.shiftKey && e.key.startsWith('Arrow')) {
          e.preventDefault();e.stopPropagation();
          pin(pinned ?? labels);
          const dx=e.key==='ArrowLeft' ? -48 : e.key==='ArrowRight' ? 48 : 0;
          move(v=>orbitBy(v,dx,dx ? 0 : e.key==='ArrowUp' ? 55 : -55));
          return;
        }
        pin(undefined);
        const pan = (x:number,y:number) => move(v => atlasPan(v, {x:540,y:320}, {x:540+x, y:320+y}));
        if (e.key === '+' || e.key === '=') zoom(1.25);
        else if (e.key === '-') zoom(.8);
        else if (e.key === '0') reset();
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
        if (e.button!==0) return;
        pointer.current=undefined;
        moved.current=false;
        drag.current={start:point(e.currentTarget,e),orbit:orbit!==e.shiftKey};
      }}
      onPointerMove={e => {
        const d = drag.current, p = point(e.currentTarget, e);
        if (!d) {
          if (!flying && e.target === e.currentTarget) {
            const item = hit(p);
            show(item.section, item.node?.id, p);
          }
          return;
        }
        const start=d.start;
        if (!moved.current) {
          if (Math.hypot(p.x-start.x,p.y-start.y)<4) return;
          if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
          moved.current=true;
          if (!flying) pin(pinned ?? labels);
          show();
        }
        move(v=>d.orbit ? orbitBy(v,p.x-start.x,start.y-p.y) : atlasPan(v,start,p));
        d.start=p;
      }}
      onPointerUp={e=>{
        if (drag.current && !moved.current && !flying && e.currentTarget===e.target) {
          const item=hit(point(e.currentTarget,e));
          if (item.section) visit(item.section);
          else if (item.node) pick(item.node.id);
          else back();
        }
        end();
      }}
      onClickCapture={e=>{if (moved.current && e.detail) e.stopPropagation();}}
      onPointerLeave={()=>{if (!moved.current) end();}}
      onPointerCancel={end} onLostPointerCapture={end}>
      {destination && <g key={selected} data-memory-tracking aria-hidden pointerEvents="none"
        color={section?.color ?? '#9fc6ff'} style={{animation: `atlas-track ${flightMs}ms both`}}
        transform={`translate(${Math.max(half+8,Math.min(1072-half,destination.x))},${Math.max(70,Math.min(555,destination.y))})`}>
        <circle r="4" fill="currentColor" />
        <line y1="-4" y2="-26" stroke="currentColor" />
        <rect x={-half} y="-50" width={half*2} height="24" rx="6" fill="#191e24" stroke="currentColor" />
        <text y="-38" textAnchor="middle" dominantBaseline="central" fill="#eff6ff" fontSize="14" fontWeight="600">{name}</text>
      </g>}
      {!flying && (section?.nodes ?? graph.nodes).map(n => {
        if (!matched.has(n) || (overview && n.agentId===CONDUCTOR_ID)) return null;
        // Large maps use canvas picking. Keep agents keyboard accessible inside their sector.
        if ((section?.nodes ?? graph.nodes).length>160 && !(section && (n.kind==='agent' || n.agentId))) return null;
        const p = points.get(n)!;
        const area = !section && !filtering && sections.length > 1 ? sections.find(s => s.name === n.workspace) : undefined;
        return <g key={n.id} data-memory-node={n.id} transform={'translate(' + p.x + ' ' + p.y + ')'}
          onMouseEnter={() => show(area, area ? '' : n.id)} onMouseLeave={() => show()}
          onFocus={() => show(area, area ? '' : n.id)} onBlur={() => show()}>
          <MapButton label={n.title + ' · ' + n.workspace} onClick={() => area ? visit(area) : pick(n.id)}>
            <circle r="10" fill="transparent" />
          </MapButton>
        </g>;
      })}
      {!flying && !section && !dense && !filtering && (view.k >= 1.55 ? graph.detailLabels : graph.labels).map(({ node, text, x, y }) => {
        const p = points.get(node)!;
        return <text key={node.id} data-memory-label={node.id} x={p.x + x - node.x} y={p.y + y - node.y}
          textAnchor="middle" dominantBaseline="central" className="cursor-pointer"
          onMouseEnter={() => show(undefined, node.id)} onMouseLeave={() => show()} onClick={() => pick(node.id)}
          fontSize="14" fill="var(--g-ink)" opacity={matched.has(node) ? 1 : .2}
          stroke="var(--g-bg)" strokeWidth="5" strokeLinejoin="round" paintOrder="stroke">{text}</text>;
      })}
      {section && <g pointerEvents="none" aria-hidden>
        {labels.filter(l=>!l.hidden).map(l => <line key={l.nodeId ?? l.folder}
          x1={l.anchor.x} y1={l.anchor.y} x2={l.x} y2={l.y} stroke={l.color} strokeWidth=".85" opacity=".5" />)}
      </g>}
      {labels.map(l => {
        if (l.hidden) return null;
        if (l.nodeId) return <MapButton key={l.nodeId} data-memory-label={l.nodeId} label={'Open ' + l.text}
          onClick={() => pick(l.nodeId!)}>
          <text x={l.x} y={l.y} textAnchor="middle" dominantBaseline="central" fontSize={filtering ? 14 : 12} fill={filtering ? 'var(--dashboard-blue)' : 'var(--g-ink)'}
            onMouseEnter={() => show(undefined, l.nodeId)} onMouseLeave={() => show()}
            stroke="var(--g-bg)" strokeWidth="4" strokeLinejoin="round" paintOrder="stroke">{l.text}</text>
        </MapButton>;
        const area = l.folder ? byWorkspace.get(l.workspace)?.find(t => t.name === l.folder) : sections.find(s => s.name === l.workspace);
        const lit = !!preview && preview === area;
        return <g key={l.workspace + ':' + (l.folder ?? '')}
          onMouseEnter={() => show(area)} onMouseLeave={() => show()} onFocus={() => show(area)} onBlur={() => show()}>
          <MapButton label={'Explore ' + l.text} data-memory-workspace={l.folder ? undefined : l.workspace}
            data-memory-folder={l.folder} onClick={() => visit(area)}>
            <rect x={l.x - l.w / 2} y={l.y - 11} width={l.w} height="22" rx="6" fill={lit ? 'var(--g-card-2)' : 'var(--g-bg)'}
              fillOpacity=".94" stroke={l.color} strokeOpacity={lit ? 1 : l.folder ? .16 : .36} />
            <text x={l.x} y={l.y} textAnchor="middle" dominantBaseline="central" fontSize={l.folder ? 12 : 14}
              fontWeight={l.folder ? 450 : 600} letterSpacing=".3" fill="var(--g-ink)">{l.text}</text>
          </MapButton>
        </g>;
      })}
      {!flying && results.map(n => {
        const p = points.get(n)!;
        return <circle key={n.id} data-memory-match={n.id} cx={p.x} cy={p.y} r={dense ? 7 : 12} pointerEvents="none"
          fill="var(--dashboard-blue)" fillOpacity=".24" stroke="var(--dashboard-blue)" strokeWidth="1.7" />;
      })}
      {overview && !flying && <g transform={'translate('+hub.x+' '+hub.y+')'}>
        <MapButton label="Ask Conductor about Memory" data-memory-conductor="" onClick={ask}>
          <circle className="orbit-face" r="34" fill="var(--g-bg)" fillOpacity=".9" stroke="var(--dashboard-blue)" strokeOpacity=".7"/>
          <g transform="translate(-26 -26)"><GlassAgent id={CONDUCTOR_ID} size={52} moving={live && !paused && !reduced}/></g>
          <text y="51" fontSize="13" textAnchor="middle" fill="var(--g-ink)" paintOrder="stroke" stroke="var(--g-bg)" strokeWidth="4">Ask Conductor</text>
        </MapButton>
      </g>}
      {hot && <circle cx={hot.x} cy={hot.y} r="11" fill="none" stroke="var(--dashboard-blue)" strokeWidth="2" pointerEvents="none" />}
    </svg>
    {!overview && <button type="button" aria-label="Back one level" data-memory-back
      className="atlas-tools absolute start-3 top-3 items-center gap-1.5 !px-3 !py-1.5 text-g-ink hover:text-[var(--dashboard-blue)] focus-visible:glass-focus"
      onClick={() => { show(); svg.current?.focus({preventScroll:true}); back(); }}>
      <ArrowLeft className="size-3.5" />Back
    </button>}
    {overview && !preview && !focus && !flying &&
      <p className="pointer-events-none absolute inset-x-0 top-3 hidden text-center text-cap text-g-muted @[480px]/atlas:block">
        {orbit ? 'Drag to orbit · Shift-drag to pan' : 'Drag to pan · Shift-drag to orbit'} · Scroll to zoom
      </p>}
    {preview && !focus && <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center pe-4 ps-24">
      <div className="atlas-tools pointer-events-none max-w-full flex-nowrap items-center gap-2 px-3 py-1.5">
        <span className="size-2 shrink-0 rounded-full" style={{backgroundColor:preview.color}} />
        <strong className="truncate font-medium text-g-ink">{preview.name}</strong>
        <span className="shrink-0 tabular-nums text-g-muted">{preview.nodes.length.toLocaleString()} {preview.nodes.length === 1 ? 'item' : 'items'}</span>
      </div>
    </div>}
    <div className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center justify-between gap-1 text-cap @max-[560px]/atlas:flex-wrap">
      <div role="group" aria-label="Map view" className="atlas-tools shrink-0">
        <button type="button" data-memory-overview aria-label="Overview" title="Return to overview (Home)"
          className={button} onClick={() => visit()}><MapIcon className="size-3.5" /><span className="hidden @[740px]/atlas:inline">Overview</span></button>
        {overview && live && automatic && !flying && !reduced && <button type="button" aria-label={orbitLabel}
          title={orbitLabel} onClick={toggle} className={button}>{paused ? <Play className="size-3.5"/> : <Pause className="size-3.5"/>}</button>}
        <button type="button" data-memory-orbit aria-label="Orbit" aria-pressed={orbit}
          title="Drag to turn and tilt, or hold Shift while panning" className={button} onClick={()=>setOrbit(true)}><Orbit className="size-4"/></button>
        <button type="button" aria-label="Pan" aria-pressed={!orbit} title="Drag across the map"
          className={button} onClick={()=>setOrbit(false)}><Hand className="size-4"/></button>
      </div>
      {!local && (section || siblings.length > 1) && <div role="group" aria-label="Explore sections"
        className="atlas-tools min-w-0 flex-nowrap items-center justify-center @max-[560px]/atlas:order-first @max-[560px]/atlas:basis-full">
        {siblings.length > 1 && <button type="button" aria-label="Previous section" title={'Previous · ' + adjacentSection(siblings,section,-1)?.name}
          className={button} onClick={() => step(-1)}><ChevronLeft className="size-4" /></button>}
        {section?.folder && <button type="button" aria-label={'Back to ' + workspace} title={'Back to ' + workspace}
          className={button + ' min-w-0 max-w-36 !shrink'} onClick={() => visit(region)}>
          <span className="truncate">{workspace}</span><span aria-hidden>/</span>
        </button>}
        {(!section?.folder || topics.length < 2) && <span aria-live="polite" className="truncate px-1.5 font-medium text-g-ink">{selected || 'Sections'}</span>}
        {index >= 0 && <span className="hidden shrink-0 pe-1.5 tabular-nums text-[#9db0ca] @[700px]/atlas:inline">
          {index + 1} / {siblings.length}
        </span>}
        {only && topics.length > 1 && <select aria-label="Jump to topic" value={folder}
          className="h-7 min-w-0 max-w-40 cursor-pointer truncate rounded-input bg-white/5 px-1.5 text-g-ink hover:bg-white/10 focus-visible:outline-1"
          onChange={e => visit(topics.find(t => t.folder === e.target.value) ?? region)}>
          <option value="">Topics ({topics.length})</option>
          {topics.map(t => <option key={t.folder} value={t.folder}>{t.name} ({t.nodes.length})</option>)}
        </select>}
        {siblings.length > 1 && <button type="button" aria-label="Next section" title={'Next · ' + adjacentSection(siblings,section,1)?.name}
          className={button} onClick={() => step(1)}><ChevronRight className="size-4" /></button>}
      </div>}
      <div role="group" aria-label="Graph zoom" className="atlas-tools shrink-0 items-center">
        <button type="button" className={button+' w-11 tabular-nums'} aria-label={pitch===90 ? 'Return to tabletop' : 'View from above'}
          onClick={()=>tilt(pitch===90 ? 27 : 90)}>{pitch}°</button>
        <input type="range" min={5} max={90} value={pitch} aria-label="Table angle"
          className="hidden w-16 cursor-ew-resize accent-[var(--dashboard-blue)] focus-visible:glass-focus @[460px]/atlas:block"
          onChange={e=>tilt(e.target.valueAsNumber)}/>
        <button type="button" aria-label="Zoom out" title="Zoom out (-)" className={button} onClick={() => zoom(.8)}><Minus className="size-3.5" /></button>
        <button type="button" aria-label="Fit graph" title="Fit graph (0)" className={button + ' w-14 tabular-nums'} onClick={reset}>{percent}%</button>
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" className={button} onClick={() => zoom(1.25)}><Plus className="size-3.5" /></button>
      </div>
    </div>
  </div>;
}
