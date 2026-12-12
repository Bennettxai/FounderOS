/**
 * The Instrument look-dev page, `/__instrument-lookdev` (B-02, B-04). Test
 * builds only: main.tsx mounts it when VITE_FOS_TEST_HOOKS=1, and a
 * production build drops it with its chunk.
 *
 * Modes (query):
 * - `frame=<id>&kgTime=<ms>`: one sheet frame, drawn once at that time and
 *   frozen (scripts/fos/instrument/lookdev.mjs renders the sheet from it).
 * - `proto=creatures200`: 200 creatures, all 8 K7 states, one draw call.
 * - `proto=states8`: one creature in each K7 state, the same body (x = 120 + 160 i, y = 300, r = 32).
 * - `perf=instrument-1000` (or instrument-530): the dial live, for the perf read.
 * - no mode: the interactive look-dev with sliders for light, hue and eyes.
 *
 * Fixtures are served beside the test build at /__kg-fixtures (never bundled).
 */
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { AGENT_STATES } from '../../creatures/rig';
import { readHookOptions } from '../../graph/scene/hooks';
import { readInstrumentColours } from '../tokens';
import { Builder, Scene } from '../scene/build';
import { buildModel, loadJson, loadNdjson, type Fixture, type FxSkill, type Model } from '../model';
import { drawDial, layoutDial } from '../scene/dial';
import { FRAMES, frameById, type FrameCtx, type FrameOut } from './frames';
import { DEFAULT_SHADE, InstrumentGL, type ShadeParams, type View } from '../gl/renderer';

export type LookdevApi = {
  ready: boolean;
  error: string | null;
  frames: { id: string; title: string; defaultT: number; clip?: { from: number; to: number } }[];
  /** Draw a frame at a time; resolves after the frame (and its DOM) is on screen. */
  render(id: string, t: number): Promise<void>;
  /** Draws so far, and per-frame CPU and GPU ms since the last reset. */
  stats(): { frames: number; cpu: number[]; gpu: number[]; drawCalls: number; instances: number; uniformWrites: number; uploads: number; renderer: string };
  reset(): void;
  setShade(p: Partial<ShadeParams>): void;
  loseContext(): boolean;
};

declare global {
  interface Window {
    __instrumentLookdev?: LookdevApi;
  }
}

const W = 1440;
const H = 900;

export function InstrumentLookdev() {
  const stageRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const [dom, setDom] = useState<FrameOut['dom'] | null>(null);
  const [model, setModel] = useState<Model | null>(null);
  const [shade, setShadeState] = useState<ShadeParams>(DEFAULT_SHADE);
  const [frameId, setFrameId] = useState(FRAMES[0].id);
  const [time, setTime] = useState(4000);
  const q = new URLSearchParams(location.search);
  const interactive = !q.get('frame') && !q.get('proto') && !q.get('perf');
  const apiRef = useRef<{ gl: InstrumentGL; ctx: FrameCtx } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    const stats = { frames: 0, cpu: [] as number[], drawCalls: 0, instances: 0, uniformWrites: 0, uploads: 0 };
    const hooks = readHookOptions();
    const api: LookdevApi = {
      ready: false,
      error: null,
      frames: FRAMES.map((f) => ({ id: f.id, title: f.title, defaultT: f.defaultT, clip: f.clip })),
      render: async () => {},
      stats: () => ({ ...stats, cpu: stats.cpu.slice(), gpu: apiRef.current?.gl.gpuMs.slice() ?? [], renderer: 'webgl2' }),
      reset: () => {
        stats.cpu = [];
        if (apiRef.current) apiRef.current.gl.gpuMs.length = 0;
      },
      setShade: () => {},
      loseContext: () => {
        const ext = apiRef.current?.gl.gl.getExtension('WEBGL_lose_context');
        ext?.loseContext();
        return Boolean(ext);
      },
    };
    window.__instrumentLookdev = api;

    (async () => {
      // The overlay's type needs the mono face before the first draw (deterministic frames).
      await document.fonts.load('10px "Geist Mono"').catch(() => null);
      await document.fonts.load('20px "Geist"').catch(() => null);
      await document.fonts.ready;
      const [fx530, fx1000, docs, ingest] = await Promise.all([
        loadJson<Fixture>('instrument-530.json'),
        loadJson<Fixture>('instrument-1000.json'),
        loadJson<Fixture>('docs-8169.json'),
        loadNdjson('k6-ingest.ndjson'),
      ]);
      if (cancelled) return;
      const colours = readInstrumentColours(fx530.departments.map((d) => d.colour_token));
      const gl = new InstrumentGL(glRef.current!, overlayRef.current!, colours);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      gl.resize(W, H, dpr);
      const ctx: FrameCtx = {
        W,
        H,
        dpr,
        colours,
        model530: buildModel(fx530, colours),
        model1000: buildModel(fx1000, colours),
        modelDocs: buildModel(fx530, colours, docs),
        ingest,
        measure: (text, size, font = 'mono', track = 0) => gl.measure(text, size, font, track),
      };
      apiRef.current = { gl, ctx };
      setModel(ctx.model530);

      const draw = (views: View[], t: number) => {
        const t0 = performance.now();
        const r = gl.render(views, t);
        stats.cpu.push(performance.now() - t0);
        stats.frames++;
        stats.drawCalls = r.drawCalls;
        stats.instances = r.instances;
        stats.uniformWrites = r.uniformWrites;
        stats.uploads = r.uploads;
      };
      const nextFrame = () => new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => res())));
      api.render = async (id, t) => {
        const f = frameById(id);
        if (!f) throw new Error(`no frame ${id}`);
        const out = f.render(ctx, t);
        setDom(out.dom ?? null);
        draw(out.views, t);
        await nextFrame();
        // A DOM overlay (the kit card) settles over a few more frames: wait until it is mounted and fonts are in.
        if (out.dom) {
          await document.fonts.ready;
          await nextFrame();
          // Draw again under the mounted card, so its frost samples this frame and not the one before it.
          draw(out.views, t);
          await nextFrame();
          await nextFrame();
        }
        gl.pollTimers();
      };
      api.setShade = (p) => {
        gl.shade = { ...gl.shade, ...p };
      };

      const proto = q.get('proto');
      const perf = q.get('perf');
      const frame = q.get('frame');
      if (frame) {
        await api.render(frame, hooks.frozenTime ?? frameById(frame)?.defaultT ?? 0);
      } else if (proto === 'creatures200' || proto === 'states8' || perf) {
        // Live loops: the perf read and the creature prototype. The scene is built once; frames write uniforms only.
        const scene = new Scene();
        const b = new Builder(scene, dpr, ctx.measure);
        let views: View[];
        if (proto === 'states8') {
          // One creature in each of the 8 K7 states, the same body: only eyes and ring may differ.
          const a = ctx.model530.depts[0].agents[0];
          AGENT_STATES.forEach((st, i) =>
            b.creature({
              x: 120 + i * 160,
              y: 300,
              r: 32,
              body: a.colours.body,
              low: a.colours.low,
              seed: a.seed,
              state: st,
              progress: st === 'working' ? 0.63 : null,
              talkMs: 140,
              slot: a.slot,
              stateT0: -10_000,
              morphT0: -10_000,
            }),
          );
          views = [{ rect: { x: 0, y: 0, w: W, h: H }, camera: { scale: 1, cx: W / 2, cy: H / 2 }, scene }];
        } else if (proto === 'creatures200') {
          const m = ctx.model1000;
          // instrument-1000's 199 workers and its Conductor: the fixture's 200 creatures.
          const agents = m.depts.flatMap((d) => d.agents).slice(0, 199);
          agents.forEach((a, i) => {
            const col = i % 20;
            const row = Math.floor(i / 20);
            b.creature({
              x: 60 + col * 66,
              y: 70 + row * 82,
              r: 20,
              body: a.colours.body,
              low: a.colours.low,
              seed: a.seed,
              state: AGENT_STATES[i % 8],
              progress: i % 16 === 3 ? 0.63 : null,
              talkMs: 140,
              slot: a.slot,
              gaze: [0.2, 0.1],
            });
          });
          b.creature({ x: 60 + 19 * 66, y: 70 + 9 * 82, r: 20, body: m.conductor.colours.body, low: m.conductor.colours.low, seed: m.conductor.seed, state: 'idle', conductor: true, slot: 8 });
          views = [{ rect: { x: 0, y: 0, w: W, h: H }, camera: { scale: 1, cx: W / 2, cy: H / 2 }, scene }];
        } else {
          const m = perf === 'instrument-530' ? ctx.model530 : ctx.model1000;
          const L = layoutDial(m, W, H, 0);
          drawDial(b, m, L, { colours, t: 0 });
          views = [{ rect: { x: 0, y: 0, w: W, h: H }, camera: { scale: 1, cx: 0, cy: 0 }, scene }];
        }
        const loop = (now: number) => {
          if (cancelled) return;
          const t = hooks.frozenTime ?? now;
          draw(views, t);
          gl.pollTimers();
          if (hooks.frozenTime === null) raf = requestAnimationFrame(loop);
        };
        raf = requestAnimationFrame(loop);
      } else {
        await api.render(FRAMES[0].id, 4000);
      }
      api.ready = true;
      document.documentElement.dataset.lookdevReady = '1';
    })().catch((e: unknown) => {
      api.error = String(e instanceof Error ? (e.stack ?? e.message) : e);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      delete window.__instrumentLookdev;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Interactive: redraw on a slider change.
  useEffect(() => {
    if (!interactive || !apiRef.current) return;
    const { gl, ctx } = apiRef.current;
    if (gl.shade.hue !== shade.hue) {
      // The hue slider: rebuild the creature bodies (OKLCH from each department token, shifted).
      ctx.model530 = buildModel(ctx.model530.fx, ctx.colours, undefined, shade.hue);
      ctx.model1000 = buildModel(ctx.model1000.fx, ctx.colours, undefined, shade.hue);
    }
    gl.shade = shade;
    void window.__instrumentLookdev?.render(frameId, time);
  }, [interactive, shade, frameId, time, model]);

  const card = dom?.kind === 'skill-card' && model ? <SkillCard model={model} skillId={dom.skillId} /> : null;

  return (
    <div data-testid="instrument-lookdev" style={{ background: 'var(--in-ground)', color: 'var(--in-ink-100)', minHeight: '100vh' }}>
      <div ref={stageRef} data-fos-stage="instrument" style={{ position: 'relative', width: W, height: H, overflow: 'hidden', background: 'var(--in-ground)' }}>
        <canvas ref={glRef} data-instrument-canvas style={{ position: 'absolute', inset: 0 }} />
        <canvas ref={overlayRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
        {card}
      </div>
      {interactive && <Controls shade={shade} setShade={setShadeState} frameId={frameId} setFrameId={setFrameId} time={time} setTime={setTime} />}
    </div>
  );
}

/** The skill card (§7.7), from the kit: card, badges, button. Frame 6 shows it open. */
function SkillCard({ model, skillId }: { model: Model; skillId: string }) {
  const dept = model.depts.find((d) => d.skills.some((s) => s.id === skillId));
  const skill = dept?.skills.find((s) => s.id === skillId) as FxSkill | undefined;
  if (!dept || !skill) return null;
  const now = Date.parse(model.fx.now);
  const ago = (iso: string) => {
    const d = Math.floor((now - Date.parse(iso)) / 86_400_000);
    return d <= 0 ? 'today' : `${d} day${d === 1 ? '' : 's'} ago`;
  };
  const owner = dept.agents.find((a) => a.id === skill.agent_id);
  // The last 5 runs: the fixture's skills in this group stand in for fos_skill_runs (P3 reads the real table).
  const runs = dept.skills.filter((s) => s.group === skill.group && s.runs > 0).slice(0, 5);
  return (
    // Fully opaque over the stage: the kit's solid layer under the card face, so nothing on the stage shows through.
    <div data-testid="skill-card" style={{ position: 'absolute', left: 16, top: 120, width: 360, background: 'var(--gl-layer)', borderRadius: 'var(--g-r-card)' }}>
      <Card padding="lg">
        <div style={{ fontFamily: 'var(--in-font-mono)', fontSize: 10, letterSpacing: '0.18em', color: 'var(--in-ink-56)' }}>
          {dept.name.toUpperCase()} › {skill.group.toUpperCase()}
        </div>
        <div style={{ fontSize: 20, marginTop: 8, color: 'var(--g-ink)' }}>{skill.name}</div>
        <div style={{ fontSize: 13, marginTop: 4, color: 'var(--g-muted)' }}>{owner ? `${owner.name} runs this for ${dept.name}.` : `A ${dept.name} skill.`}</div>
        <div style={{ display: 'flex', gap: 6, marginTop: 14 }}>
          <Badge size="sm">Reads your brain</Badge>
          {skill.runs > 0 && <Badge size="sm">You've run this</Badge>}
        </div>
        <div style={{ fontFamily: 'var(--in-font-mono)', fontSize: 11, lineHeight: 1.5, marginTop: 16, color: 'var(--g-muted)' }}>
          Run {skill.runs} times by your team ·
          <br />
          last run {ago(skill.last_run_at)}
        </div>
        <div style={{ marginTop: 12, display: 'grid', gap: 6 }}>
          {runs.map((r) => (
            <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--g-muted)', fontFamily: 'var(--in-font-mono)' }}>
              <span style={{ color: 'var(--g-ink)', fontFamily: 'var(--g-font-sans)' }}>{r.name}</span>
              <span>{ago(r.last_run_at)}</span>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 18 }}>
          <Button variant="link" size="sm">
            Edit skill
          </Button>
        </div>
        <Button style={{ width: '100%', marginTop: 10 }}>Start</Button>
      </Card>
    </div>
  );
}

function Controls(p: { shade: ShadeParams; setShade: (s: ShadeParams) => void; frameId: string; setFrameId: (s: string) => void; time: number; setTime: (n: number) => void }) {
  const slider = (key: keyof ShadeParams, min: number, max: number, step: number) => (
    <label key={key} style={{ display: 'grid', gridTemplateColumns: '120px 1fr 60px', gap: 8, alignItems: 'center', fontFamily: 'var(--in-font-mono)', fontSize: 11 }}>
      <span>{key}</span>
      <input type="range" min={min} max={max} step={step} value={p.shade[key] as number} onChange={(e) => p.setShade({ ...p.shade, [key]: Number(e.target.value) })} />
      <span>{(p.shade[key] as number).toFixed(3)}</span>
    </label>
  );
  return (
    <div style={{ padding: 24, display: 'grid', gap: 8, maxWidth: 720 }}>
      <label style={{ fontFamily: 'var(--in-font-mono)', fontSize: 11 }}>
        frame{' '}
        <select value={p.frameId} onChange={(e) => p.setFrameId(e.target.value)}>
          {FRAMES.map((f) => (
            <option key={f.id} value={f.id}>
              {f.id} {f.title}
            </option>
          ))}
        </select>
      </label>
      <label style={{ display: 'grid', gridTemplateColumns: '120px 1fr 60px', gap: 8, fontFamily: 'var(--in-font-mono)', fontSize: 11 }}>
        <span>time</span>
        <input type="range" min={0} max={8000} step={10} value={p.time} onChange={(e) => p.setTime(Number(e.target.value))} />
        <span>{p.time}</span>
      </label>
      {slider('lightYaw', -1.5, 1.5, 0.01)}
      {slider('lightPitch', -1.5, 1.5, 0.01)}
      {slider('wrap', 0, 1, 0.01)}
      {slider('rim', 0, 1, 0.01)}
      {slider('window', 0, 1, 0.01)}
      {slider('windowSoft', 0.005, 0.2, 0.005)}
      {slider('eyeYaw', 0.1, 0.6, 0.005)}
      {slider('eyePitch', -0.3, 0.4, 0.005)}
      {slider('eyeStroke', 0.02, 0.12, 0.001)}
      {slider('eyeHalf', 0.08, 0.3, 0.005)}
      {slider('hue', -180, 180, 1)}
      <label style={{ fontFamily: 'var(--in-font-mono)', fontSize: 11 }}>
        eye ink{' '}
        <select value={p.shade.eyeInk} onChange={(e) => p.setShade({ ...p.shade, eyeInk: e.target.value as ShadeParams['eyeInk'] })}>
          <option value="ground">ground (contrast-safe)</option>
          <option value="ink">ink-100 (§6.3 as written)</option>
        </select>
      </label>
    </div>
  );
}
