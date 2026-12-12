import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { StrictMode, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { CanvasEngine } from '../engine';
import type { KindRenderer, Level, LiveProps, SnapshotProps } from '../kinds/contract';
import { registerRenderer } from '../kinds/registry';
import { LiveBudgets } from '../lod/budgets';
import { COMPILED_BUDGETS } from '../lod/load';
import { CanvasStage } from '../plane/stage';
import { MemoryTransport } from '../sync/memory';
import type { CanvasWindow, LiveCost, WindowKind } from '../types';
import { KINDS } from './kinds';
import './bench.css';

/**
 * The engine's perf page (C-33, C-34, C-35; test builds only: main.tsx
 * mounts it at /__canvas-engine when VITE_FOS_TEST_HOOKS=1, and any other
 * build drops it). The P0 fixtures' windows on the real engine: the plane,
 * the camera, frames, gestures, snapping and the LOD controller, saving to
 * an in-memory authority. Bench renderers stand in for T, V and M06 with
 * the same live load the P0 prototype measured:
 *
 * - `terminal_local`: xterm.js streaming the fixture origin's seeded ANSI,
 *   WebGL when hot and the DOM renderer when warm (C §3.7), its last screen
 *   as text when cold;
 * - `browser_embed`: each page on its own site (f<seed>.localhost on the
 *   fixture origin's port), mounted hot and warm, a card when cold or frozen;
 * - `video`: the 1080p30 clip playing when hot, paused when warm;
 * - `computer`: the JPEG desktop stream drawn when hot, its last frame kept
 *   when warm;
 * - chats, notes and widgets: their static bodies.
 *
 * Levels are the engine's own: budgets.json (or `?budgets=` for the sweep)
 * and the camera decide them. `window.__canvasEngineBench` is what the perf
 * specs read (web/tests/e2e/canvas/perf/engine.ts).
 */

type Rect = { x: number; y: number; w: number; h: number };
type FxWindow = { id: string; kind: WindowKind; live_cost: LiveCost; title: string; rect: Rect; z: string; state?: string; props: Record<string, unknown> };
type Fixture = { name: string; world: { w: number; h: number }; bench: { camera: { zoom: number | 'fit' }; drag: string | null; resize: string | null }; windows: FxWindow[] };

const q = new URLSearchParams(location.search);
const FIXTURE = q.get('fixture') ?? 'scenario-a';
const ORIGIN = q.get('origin') ?? 'http://localhost:5393';
const WS_ORIGIN = ORIGIN.replace(/^http/, 'ws');

const stats = { iframeLoads: 0, termBytes: 0, termWrites: 0, streamFrames: 0, videosPlaying: 0, glContextLost: 0 };
/** Windows whose live content has shown its first sign of life (an iframe load, a terminal byte, a playing video, a stream frame). */
const alive = new Set<string>();
const bench = {
  ready: false,
  error: null as string | null,
  fixture: FIXTURE,
  levels: {} as Record<string, Record<Level, number>>,
  stats,
  ids: { drag: '', resize: '' },
  iframeUrls: [] as string[],
  camera: () => ({ x: 0, y: 0, z: 1 }),
  reset: () => 0,
  engine: null as CanvasEngine | null,
};
(window as unknown as { __canvasEngineBench: typeof bench }).__canvasEngineBench = bench;

const siteUrl = (path: string) => {
  const site = new URL(ORIGIN);
  site.hostname = `f${/seed=(\d+)/.exec(path)?.[1] ?? '0'}.${site.hostname}`;
  return `${site.origin}${path}`;
};

// ---------------------------------------------------------------- renderers

function EmbedLive({ win, level }: LiveProps) {
  const url = siteUrl(String(win.props.url));
  return (
    <iframe
      className="cv-bench-fill"
      title={win.title}
      src={url}
      sandbox="allow-scripts allow-forms allow-popups"
      allow=""
      referrerPolicy="no-referrer"
      {...({ credentialless: '' } as Record<string, string>)}
      style={level === 'warm' ? { pointerEvents: 'none' } : undefined}
      onLoad={() => {
        stats.iframeLoads++;
        alive.add(win.id);
        if (!bench.iframeUrls.includes(url)) bench.iframeUrls.push(url);
      }}
    />
  );
}

function Card({ title, line }: { title: string; line: string }) {
  return (
    <div className="cv-bench-card">
      <b>{title}</b>
      <small>{line}</small>
    </div>
  );
}

function TerminalLive({ win, level, provideSnapshot }: LiveProps) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current!;
    const term = new Terminal({ fontSize: 12, fontFamily: 'Menlo, monospace', scrollback: 1000, cursorBlink: false });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    let gl: WebglAddon | null = null;
    if (level === 'hot') {
      gl = new WebglAddon();
      gl.onContextLoss(() => {
        stats.glContextLost++;
        gl?.dispose();
        gl = null;
      });
      term.loadAddon(gl);
    }
    fit.fit();
    // A terminal refits at most every 50 ms while its window resizes.
    let fitTimer = 0;
    const ro = new ResizeObserver(() => {
      if (!fitTimer)
        fitTimer = window.setTimeout(() => {
          fitTimer = 0;
          fit.fit();
        }, 50);
    });
    ro.observe(el);
    const ws = new WebSocket(`${WS_ORIGIN}${String(win.props.stream)}`);
    ws.onmessage = (e) => {
      const s = String(e.data);
      stats.termBytes += s.length;
      stats.termWrites++;
      term.write(s);
      alive.add(win.id);
    };
    const off = provideSnapshot(() => {
      const b = term.buffer.active;
      const lines: string[] = [];
      for (let i = Math.max(0, b.length - term.rows); i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
      return { type: 'text', text: lines.join('\n') };
    });
    return () => {
      off();
      ro.disconnect();
      clearTimeout(fitTimer);
      ws.close();
      gl?.dispose();
      term.dispose();
    };
  }, [win.id, win.props.stream, level, provideSnapshot]);
  return <div ref={host} className="cv-bench-fill cv-bench-term" />;
}

function TerminalSnapshot({ win, snapshot }: SnapshotProps) {
  return <pre className="cv-bench-snap">{snapshot?.type === 'text' ? snapshot.text : `${win.title}\nlast screen kept as text`}</pre>;
}

function VideoLive({ win, level }: LiveProps) {
  const v = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = v.current!;
    if (level === 'hot') void el.play().catch(() => undefined);
    else el.pause();
  }, [level]);
  return (
    <video
      ref={v}
      className="cv-bench-fill"
      muted
      loop
      playsInline
      preload="auto"
      src={`/__canvas-fixtures/${String(win.props.src)}`}
      onPlaying={() => {
        stats.videosPlaying++;
        alive.add(win.id);
      }}
      onLoadedData={() => level === 'warm' && alive.add(win.id)}
    />
  );
}

function StreamLive({ win, level }: LiveProps) {
  const c = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    // Warm keeps the last frame drawn; only a hot stream reads frames.
    if (level !== 'hot') {
      alive.add(win.id);
      return;
    }
    const canvas = c.current!;
    const g = canvas.getContext('2d')!;
    const ws = new WebSocket(`${WS_ORIGIN}${String(win.props.stream)}`);
    ws.binaryType = 'blob';
    let busy = false;
    ws.onmessage = (e) => {
      // A frame that arrives while the last one decodes is dropped, as a live viewer would.
      if (busy) return;
      busy = true;
      createImageBitmap(e.data as Blob)
        .then((bmp) => {
          g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
          bmp.close();
          stats.streamFrames++;
          alive.add(win.id);
        })
        .finally(() => (busy = false));
    };
    return () => ws.close();
  }, [win.id, win.props.stream, level]);
  return <canvas ref={c} className="cv-bench-fill" width={1280} height={800} />;
}

function StaticBody({ win }: { win: CanvasWindow }) {
  const p = win.props as Record<string, unknown>;
  if (win.kind === 'agent_chat')
    return (
      <div className="cv-bench-body">
        {(p.messages as { from: string; text: string }[]).map((m, i) => (
          <p key={i} data-from={m.from}>
            {m.text}
          </p>
        ))}
      </div>
    );
  if (win.kind === 'notes')
    return (
      <div className="cv-bench-body">
        {(p.blocks as { kind: string; text: string; checked?: boolean }[]).map((b, i) => (b.kind === 'h1' ? <h1 key={i}>{b.text}</h1> : <p key={i}>{b.text}</p>))}
      </div>
    );
  return (
    <div className="cv-bench-body">
      <span>{String(p.label)}</span>
      <strong>{String(p.value)}</strong>
      <div className="cv-bench-spark">
        {(p.series as number[]).map((v, i) => (
          <span key={i} style={{ height: `${v}%` }} />
        ))}
      </div>
    </div>
  );
}

const staticRenderer = (kind: WindowKind): KindRenderer => ({ kind, Live: ({ win }) => <StaticBody win={win} />, Snapshot: ({ win }) => <StaticBody win={win} /> });

const RENDERERS: KindRenderer[] = [
  { kind: 'browser_embed', Live: EmbedLive, Snapshot: ({ win, level }) => <Card title={new URL(siteUrl(String(win.props.url))).host} line={level === 'frozen' ? 'Paused to save memory' : 'Web page'} /> },
  { kind: 'terminal_local', Live: TerminalLive, Snapshot: TerminalSnapshot },
  { kind: 'video', Live: VideoLive, Snapshot: ({ win }) => <Card title={win.title} line="Poster" /> },
  { kind: 'computer', Live: StreamLive, Snapshot: ({ win }) => <Card title={win.title} line="Last frame" /> },
  staticRenderer('agent_chat'),
  staticRenderer('notes'),
  staticRenderer('widget'),
];

// ---------------------------------------------------------------- page

function tally(engine: CanvasEngine): Record<string, Record<Level, number>> {
  const out: Record<string, Record<Level, number>> = {};
  for (const w of engine.windows()) {
    const row = (out[engine.costOf(w)] ??= { hot: 0, warm: 0, cold: 0, frozen: 0 });
    row[engine.getLevel(w.id)]++;
  }
  return out;
}

function budgetsFromQuery() {
  const raw = q.get('budgets');
  if (!raw) return COMPILED_BUDGETS;
  return LiveBudgets.parse(JSON.parse(raw));
}

async function start(root: HTMLElement) {
  const res = await fetch(`/__canvas-fixtures/${FIXTURE}.json`);
  if (!res.ok) throw new Error(`fixture ${FIXTURE}: ${res.status}`);
  const fx = (await res.json()) as Fixture;
  bench.ids = { drag: fx.bench.drag ?? '', resize: fx.bench.resize ?? '' };
  const windows: CanvasWindow[] = fx.windows.map((w) => ({ id: w.id, space_id: 'bench', kind: w.kind, ref: null, rect: { ...w.rect }, z: w.z, state: 'normal', group_id: null, title: w.title, locked: false, props: { ...w.props }, version: 1 }));
  for (const r of RENDERERS) registerRenderer(r);
  const transport = new MemoryTransport({ kinds: KINDS, windows });
  // Windows open at zoom 1, so terminals measure their cells unscaled; reset() moves the camera after.
  const engine = new CanvasEngine({ spaceId: 'bench', transport, kinds: KINDS, windows, budgets: budgetsFromQuery(), operator: true, camera: { x: 24, y: 24, zoom: 1 } });
  bench.engine = engine;
  bench.camera = () => {
    const c = engine.camera.get();
    return { x: c.x, y: c.y, z: c.zoom };
  };
  bench.reset = () => {
    const vw = innerWidth;
    const vh = innerHeight;
    const z = fx.bench.camera.zoom === 'fit' ? Math.min(2, Math.max(0.1, Math.min((vw - 48) / fx.world.w, (vh - 48) / fx.world.h))) : fx.bench.camera.zoom;
    engine.camera.set({ zoom: z, x: (vw - fx.world.w * z) / 2, y: (vh - fx.world.h * z) / 2 });
    return z;
  };
  createRoot(root).render(
    <StrictMode>
      <div className="cv-bench-page">
        <CanvasStage engine={engine} label="Canvas benchmark" zoomPill={false} dock={false} />
      </div>
    </StrictMode>,
  );
  // Let the windows mount at zoom 1, then go to the fixture's camera and wait for the levels to settle and every
  // live window to show life.
  await new Promise((r) => setTimeout(r, 300));
  bench.reset();
  const t0 = performance.now();
  let stableSince = performance.now();
  let lastKey = '';
  for (;;) {
    await new Promise((r) => setTimeout(r, 100));
    const key = engine
      .windows()
      .map((w) => engine.getLevel(w.id))
      .join(',');
    if (key !== lastKey) {
      lastKey = key;
      stableSince = performance.now();
    }
    const waiting = engine.windows().filter((w) => {
      const l = engine.getLevel(w.id);
      return (l === 'hot' || l === 'warm') && engine.costOf(w) !== 'none' && !alive.has(w.id);
    });
    if (!waiting.length && performance.now() - stableSince > 600) break;
    if (performance.now() - t0 > 45_000) throw new Error(`not ready in 45 s: waiting for ${waiting.map((w) => w.id).join(', ')}`);
  }
  bench.levels = tally(engine);
  bench.ready = true;
}

/** Mount the engine's perf page (test builds only; see main.tsx). */
export function mountBench(root: HTMLElement): void {
  start(root).catch((e: unknown) => {
    bench.error = e instanceof Error ? e.message : String(e);
  });
}
