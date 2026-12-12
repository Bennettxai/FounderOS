/**
 * Replay the week (spec/v3/workstreams/B-brain.md §7.10, B-39): the last 7
 * days in 20,000 ms. Documents appear at their age radius by `modified_at`,
 * agents by hire date, and the logged K6 events (migration 332, through
 * `GET /api/v1/fos/brain/replay`) replay as pulses at 30,000x real time, with
 * the date in mono top left ("TUE 08 DEC"). Pause, scrub and Esc. It reads
 * only stored history: nothing here is made up. Calm plays it as 7 still
 * frames, one per day.
 */
import * as React from 'react';
import { API_BASE_URL } from '@/api/config';
import { getWorkspaceId } from '@/api/workspace';
import { Slider } from '@/components/ui/slider';
import type { K6Event, Model } from '../model';
import type { StageHandle } from './stage';

export const REPLAY_MS = 20_000;
export const REPLAY_DAYS = 7;
const DAY = 86_400_000;

export type ReplayPayload = {
  events: K6Event[];
  nodes: { id: string; kind: string; department_id: string | null; modified_at: string | null }[];
  agents: { id: string; department_id: string | null; hired_at: string | null }[];
  truncated: boolean;
};

const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** "TUE 08 DEC" in UTC, the replay's date plate. */
export const replayDate = (ms: number) => {
  const d = new Date(ms);
  return `${DOW[d.getUTCDay()]} ${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]}`;
};

/** Replay progress (0..REPLAY_MS) to the replayed instant, over [from, to]. Calm steps whole days. */
export function replayInstant(progress: number, from: number, to: number, calm: boolean): number {
  const k = Math.min(1, Math.max(0, progress / REPLAY_MS));
  if (!calm) return from + (to - from) * k;
  const day = Math.min(REPLAY_DAYS - 1, Math.floor(k * REPLAY_DAYS));
  return from + (day + 1) * DAY - 1;
}

/** The model as it stood at `instant`: documents modified by then (at their age then), agents hired by then. */
export function modelAt(model: Model, instant: number): Model {
  const now = Date.parse(model.fx.now);
  const ageThen = (ageNow: number) => ageNow - (now - instant) / DAY;
  const keep = (d: { age_days: number }) => ageThen(d.age_days) >= 0;
  const depts = model.depts.map((d) => ({
    ...d,
    docs: d.docs.filter(keep).map((x) => ({ ...x, age_days: ageThen(x.age_days) })),
    agents: d.agents.filter((a) => !a.hired_at || Date.parse(a.hired_at) <= instant),
  }));
  const documents = depts.flatMap((d) => d.docs);
  return {
    ...model,
    depts,
    documents,
    unmapped: model.unmapped.filter(keep),
    // The count then: today's true total less the documents first written after that instant (never the drawn count).
    pagesTotal: Math.max(0, model.pagesTotal - model.documents.filter((d) => !keep(d)).length),
    fx: { ...model.fx, now: new Date(instant).toISOString() },
  };
}

async function fetchReplay(from: number, to: number): Promise<ReplayPayload | null> {
  try {
    const ws = getWorkspaceId() ?? '';
    const q = new URLSearchParams({ from: new Date(from).toISOString(), to: new Date(to).toISOString() });
    const res = await fetch(`${API_BASE_URL}/api/v1/fos/brain/replay?${q}`, { credentials: 'include', headers: { 'X-Workspace-ID': ws } });
    if (!res.ok) return null;
    return (await res.json()) as ReplayPayload;
  } catch {
    return null;
  }
}

export type ReplayLayerProps = {
  stage: React.RefObject<StageHandle | null>;
  model: Model;
  calm: boolean;
  onClose: () => void;
  /** The model the stage draws while replaying (documents and agents as they stood). */
  onModel?: (m: Model | null) => void;
};

export function ReplayLayer({ stage, model, calm, onClose, onModel }: ReplayLayerProps) {
  // The week ends at the payload's own time (its built_at), so Replay and the dial agree.
  const to = React.useMemo(() => Date.parse(model.fx.now), [model]);
  const from = to - REPLAY_DAYS * DAY;
  const [data, setData] = React.useState<ReplayPayload | null | 'loading'>('loading');
  const [progress, setProgress] = React.useState(0);
  const [playing, setPlaying] = React.useState(true);
  const prog = React.useRef(0);
  const fed = React.useRef(0);
  const lastDay = React.useRef(-1);

  React.useEffect(() => {
    let off = false;
    void fetchReplay(from, to).then((d) => !off && setData(d));
    return () => {
      off = true;
    };
  }, [from, to]);

  const events = React.useMemo(() => (data && data !== 'loading' ? [...data.events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) : []), [data]);

  const apply = React.useCallback(
    (p: number) => {
      const instant = replayInstant(p, from, to, calm);
      const day = Math.floor((instant - from) / DAY);
      if (day !== lastDay.current || !calm) {
        // The model changes by the day in Calm (7 stills), and at most every 250 ms of replay otherwise.
        const step = calm ? day : Math.floor(p / 250);
        if (step !== lastDay.current) {
          lastDay.current = step;
          onModel?.(modelAt(model, instant));
        }
      }
      // Logged events up to the replayed instant become pulses (Calm: static highlights).
      while (fed.current < events.length && Date.parse(events[fed.current].at) <= instant) {
        stage.current?.feed(events[fed.current]);
        fed.current++;
      }
    },
    [from, to, calm, model, events, onModel, stage],
  );

  React.useEffect(() => {
    if (data === 'loading' || !data || !playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      prog.current = Math.min(REPLAY_MS, prog.current + (now - last));
      last = now;
      apply(prog.current);
      setProgress(prog.current);
      if (prog.current >= REPLAY_MS) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [data, playing, apply]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === ' ' && (e.target as HTMLElement | null)?.closest?.('[data-testid="instrument-stage"]')) {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  React.useEffect(() => () => onModel?.(null), [onModel]);

  const scrub = (v: number) => {
    prog.current = v;
    // Scrubbing back replays nothing twice: events after the new point are fed again as it plays forward.
    fed.current = events.findIndex((e) => Date.parse(e.at) > replayInstant(v, from, to, calm));
    if (fed.current < 0) fed.current = events.length;
    lastDay.current = -1;
    apply(v);
    setProgress(v);
  };

  const instant = replayInstant(progress, from, to, calm);
  return (
    <>
      <span className="in-plate in-replay-date" data-static="" data-testid="instrument-replay-date">
        {data === null ? 'REPLAY NOT AVAILABLE' : replayDate(instant)}
      </span>
      <div className="in-replay-bar" data-in-dom="" data-testid="instrument-replay-bar">
        <button
          type="button"
          className="in-plate"
          data-testid="instrument-replay-play"
          disabled={!data || data === 'loading'}
          onClick={() => (progress >= REPLAY_MS ? (scrub(0), setPlaying(true)) : setPlaying((p) => !p))}
        >
          {playing && progress < REPLAY_MS ? 'Pause' : progress >= REPLAY_MS ? 'Again' : 'Play'}
        </button>
        <Slider
          aria-label="Replay position"
          min={0}
          max={REPLAY_MS}
          step={calm ? REPLAY_MS / REPLAY_DAYS : 50}
          value={[progress]}
          onValueChange={(v) => scrub(Array.isArray(v) ? v[0] : (v as number))}
          data-testid="instrument-replay-scrub"
        />
        <button type="button" className="in-plate" data-testid="instrument-replay-close" onClick={onClose}>
          Close
        </button>
      </div>
    </>
  );
}
