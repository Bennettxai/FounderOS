import type { ThoughtStep } from '@/components/ui/chain-of-thought';
import type { Source as LibSource } from '@/components/ui/sources';
import type { AskSource, AskUsed } from './api';

/**
 * Ask's pure state (M07 §3.4, §5.3): the stream events folded into what the
 * tab draws, the citation markers to keep, and the type-ahead timing. No
 * React here, so the rules are unit tested.
 */
export type AskStatus = 'idle' | 'starting' | 'streaming' | 'done' | 'empty' | 'cancelled' | 'error';

export type RetrievalStage = 'intent' | 'wiki_hit' | 'chunks' | 'composing';

export const STAGES: { id: RetrievalStage | 'answer'; label: string }[] = [
  { id: 'intent', label: 'Understanding the question' },
  { id: 'wiki_hit', label: 'Checking the wiki' },
  { id: 'chunks', label: 'Finding passages' },
  { id: 'composing', label: 'Composing the context' },
  { id: 'answer', label: 'Writing the answer' },
];

export type AskView = {
  askId: string | null;
  question: string;
  status: AskStatus;
  stages: RetrievalStage[];
  sources: AskSource[];
  text: string;
  used: number[];
  dropped: number[];
  message: string | null;
  errorCode: string | null;
  usage: { tokens_in: number | null; tokens_out: number | null; cost_cents: number | null } | null;
};

export const IDLE: AskView = {
  askId: null,
  question: '',
  status: 'idle',
  stages: [],
  sources: [],
  text: '',
  used: [],
  dropped: [],
  message: null,
  errorCode: null,
  usage: null,
};

export function startAsk(question: string): AskView {
  return { ...IDLE, question, status: 'starting' };
}

export type AskEvent = { event: string; data: unknown };

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

/** Fold one SSE event into the view. Unknown events change nothing. */
export function reduceAsk(s: AskView, ev: AskEvent): AskView {
  const d = obj(ev.data);
  switch (ev.event) {
    case 'retrieval': {
      const stage = d.stage as RetrievalStage;
      if (!['intent', 'wiki_hit', 'chunks', 'composing'].includes(stage) || s.stages.includes(stage)) return { ...s, status: 'streaming' };
      return { ...s, status: 'streaming', stages: [...s.stages, stage] };
    }
    case 'sources':
      return { ...s, status: 'streaming', sources: Array.isArray(d.sources) ? (d.sources as AskSource[]) : [] };
    case 'token':
      return { ...s, status: 'streaming', text: s.text + (typeof d.text === 'string' ? d.text : '') };
    case 'citations': {
      const used = Array.isArray(d.used) ? (d.used as number[]) : [];
      const dropped = Array.isArray(d.dropped) ? (d.dropped as number[]) : [];
      return { ...s, used, dropped, text: stripMarkers(s.text, dropped) };
    }
    case 'empty':
      return { ...s, status: 'empty', message: typeof d.message === 'string' ? d.message : 'Nothing in the brain matches that yet.' };
    case 'done': {
      const u = obj(d.usage);
      const num = (v: unknown) => (typeof v === 'number' ? v : null);
      return { ...s, status: 'done', usage: { tokens_in: num(u.tokens_in), tokens_out: num(u.tokens_out), cost_cents: num(u.cost_cents) } };
    }
    case 'error': {
      const code = typeof d.code === 'string' ? d.code : 'error';
      return { ...s, status: code === 'cancelled' ? 'cancelled' : 'error', errorCode: code, message: typeof d.message === 'string' ? d.message : 'The answer failed.' };
    }
    default:
      return s;
  }
}

/** Is this the stream's last event? */
export function isTerminal(event: string): boolean {
  return event === 'done' || event === 'empty' || event === 'error';
}

/** Remove the [n] markers the citations event dropped (out of range of the sources). */
export function stripMarkers(text: string, dropped: readonly number[]): string {
  if (!dropped.length) return text;
  const set = new Set(dropped);
  return text.replace(/\[(\d{1,3})\]/g, (m, n: string) => (set.has(Number(n)) ? '' : m));
}

/** The chain-of-thought steps for the trace: done up to the last stage seen; the next one runs while streaming. */
export function traceSteps(s: AskView): ThoughtStep[] {
  const seen = new Set<string>(s.stages);
  const live = s.status === 'starting' || s.status === 'streaming';
  const answering = s.sources.length > 0 || s.text.length > 0;
  if (answering) seen.add('composing');
  if (s.status === 'done') STAGES.forEach((x) => x.id !== 'wiki_hit' && seen.add(x.id));
  const visible = STAGES.filter((x) => x.id !== 'wiki_hit' || seen.has('wiki_hit'));
  // Later stages imply the earlier ones ran (OE may skip a stage's event).
  let last = -1;
  visible.forEach((x, i) => {
    if (seen.has(x.id)) last = i;
  });
  let runningGiven = false;
  return visible.map((x, i) => {
    let status: ThoughtStep['status'];
    if (i <= last) status = 'done';
    else if (x.id === 'answer' && s.status === 'error' && answering) status = 'error';
    else if (live && !runningGiven) {
      status = 'running';
      runningGiven = true;
    } else if (live || s.status === 'idle') status = 'pending';
    else status = 'skipped';
    return { id: x.id, label: x.label, status };
  });
}

/** Ask's sources in the library's Source shape (sources, inline-citation). */
export function libSources(sources: readonly AskSource[]): LibSource[] {
  return sources.map((s) => ({ n: s.n, title: s.title, uri: s.uri, abstract: s.l0_abstract || null, kind: /^https?:/.test(s.uri) ? 'web' : 'file' }));
}

/** Markers kept vs dropped, for screen context. */
export function usedSummary(u: AskUsed | null | undefined): string {
  if (!u) return '';
  return `cited ${u.used.join(', ') || 'none'}${u.dropped.length ? `; dropped ${u.dropped.join(', ')}` : ''}`;
}

// ---- type-ahead ----

export const TYPEAHEAD_DEBOUNCE_MS = 150;
export const TYPEAHEAD_MIN = 2;
export const TYPEAHEAD_LIMIT = 8;

/**
 * Type-ahead timing (§3.4): each keystroke cancels the pending timer and the
 * in-flight request; a query under 2 characters asks nothing. `run` gets the
 * query and an AbortSignal; its result reaches `onResult` only if no newer
 * keystroke came first.
 */
export function createTypeahead<T>(opts: {
  run: (q: string, signal: AbortSignal) => Promise<T>;
  onResult: (q: string, result: T) => void;
  onError?: (q: string, err: unknown) => void;
  onClear?: () => void;
  onPending?: (q: string) => void;
  delay?: number;
  min?: number;
  setTimer?: (f: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}) {
  const delay = opts.delay ?? TYPEAHEAD_DEBOUNCE_MS;
  const min = opts.min ?? TYPEAHEAD_MIN;
  const setT = opts.setTimer ?? ((f, ms) => setTimeout(f, ms));
  const clearT = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let ctl: AbortController | null = null;
  const cancel = () => {
    if (timer !== null) clearT(timer);
    timer = null;
    ctl?.abort();
    ctl = null;
  };
  return {
    /** Feed the current input value. */
    input(raw: string) {
      cancel();
      const q = raw.trim();
      if (q.length < min) {
        opts.onClear?.();
        return;
      }
      opts.onPending?.(q);
      timer = setT(() => {
        timer = null;
        const c = new AbortController();
        ctl = c;
        opts.run(q, c.signal).then(
          (r) => {
            if (!c.signal.aborted) opts.onResult(q, r);
          },
          (err) => {
            if (!c.signal.aborted) opts.onError?.(q, err);
          },
        );
      }, delay);
    },
    cancel,
  };
}
