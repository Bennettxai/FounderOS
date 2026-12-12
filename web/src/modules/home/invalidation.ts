import { useEffect, useRef } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { FOS_TOPICS, registerTopicKeys, type FosTopic } from '@/api/events';
import { refreshSections, SECTIONS, type HomePayload, type HomeSections, type SectionName } from './api';
import { statusLine } from './model';

/**
 * Live updates (§5.4). The app's one event subscription invalidates Query
 * keys by topic; Home registers one watcher key per topic, and a watcher
 * that goes stale queues its topic's sections. After 500 ms of quiet the
 * queued sections are refetched through ?sections= and merged into the
 * cached payload, so one event never reloads the whole page.
 */
export const DEBOUNCE_MS = 500;

const ALL_AGENT: SectionName[] = ['needs_you', 'done_today', 'team', 'quick_actions'];

/** The fixed part of the topic map. `connections` depends on the payload (sectionsFor). */
export const TOPIC_SECTIONS: Partial<Record<FosTopic, readonly SectionName[]>> = {
  approvals: ['needs_you'],
  agents: [...ALL_AGENT, 'agents', 'agents_live', 'kpis'],
  threads: ALL_AGENT,
  compute: ['computers', 'needs_you', 'team'],
  usage: ['spend', 'usage'],
  studio: ['outputs', 'done_today', 'quick_actions'],
  // W04: the business sections follow their modules.
  funnel: ['revenue', 'inbound', 'by_category'],
  contentlab: ['audience'],
  brain: ['brain', 'kpis'],
  // Settings writes on its own topic (departments, the checklist, the
  // profile behind the header); the header comes back with every fetch.
  settings: ['checklist', 'team'],
};

/** Sections showing a Set up link or a Not configured state right now. */
export function sectionsWithSetup(secs: HomeSections | undefined): SectionName[] {
  if (!secs) return [];
  const out: SectionName[] = [];
  for (const name of SECTIONS) {
    const s = secs[name] as { state: string; setup?: unknown; data?: unknown } | undefined;
    if (!s) continue;
    let has = s.state === 'not_configured' || !!s.setup;
    if (!has && name === 'spend' && secs.spend?.data) {
      const d = secs.spend.data;
      has = d.credits_state !== 'ready' || (d.billing_state !== null && d.billing_state !== 'ready');
    }
    if (!has && name === 'checklist' && secs.checklist?.data) has = secs.checklist.data.steps.some((st) => !!st.setup);
    if (has) out.push(name);
  }
  return out;
}

/** The sections one event on topic makes stale. */
export function sectionsFor(topic: FosTopic, payload: HomePayload | undefined, type = ''): SectionName[] {
  if (topic === 'connections') {
    const set = new Set<SectionName>([...sectionsWithSetup(payload?.sections), 'quick_actions', 'kpis']);
    return SECTIONS.filter((s) => set.has(s));
  }
  if (topic === 'activity') return type.startsWith('settings.') ? ['checklist', 'team'] : [];
  return [...(TOPIC_SECTIONS[topic] ?? [])];
}

/** Collects sections and flushes them once after `wait` ms of quiet. */
type Timers = {
  set: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clear: (t: ReturnType<typeof setTimeout>) => void;
};
// Wrapped: a browser's setTimeout throws "Illegal invocation" when called as a method of another object.
const WINDOW_TIMERS: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (t) => clearTimeout(t),
};

export function createDebouncer(flush: (names: SectionName[]) => void, wait = DEBOUNCE_MS, timers: Timers = WINDOW_TIMERS) {
  const pending = new Set<SectionName>();
  let t: ReturnType<typeof setTimeout> | null = null;
  return {
    add(names: readonly SectionName[]) {
      if (!names.length) return;
      for (const n of names) pending.add(n);
      if (t) timers.clear(t);
      t = timers.set(() => {
        t = null;
        const out = SECTIONS.filter((s) => pending.has(s));
        pending.clear();
        flush(out);
      }, wait);
    },
    cancel() {
      if (t) timers.clear(t);
      t = null;
      pending.clear();
    },
  };
}

const WATCHED = FOS_TOPICS.filter((t) => t === 'connections' || t === 'activity' || TOPIC_SECTIONS[t]);
const watchKey = (t: FosTopic) => ['home', 'watch', t] as const;
for (const t of WATCHED) registerTopicKeys([t], watchKey(t));

/** Mount once on Home: refetches the sections each topic touches (§5.4). */
export function useHomeLive(sample: boolean, payload: HomePayload | undefined): void {
  const qc = useQueryClient();
  const latest = useRef(payload);
  useEffect(() => {
    latest.current = payload;
  }, [payload]);
  const debouncer = useRef<ReturnType<typeof createDebouncer> | null>(null);
  useEffect(() => {
    const d = createDebouncer((names) => void refreshSections(qc, sample, names, statusLine).catch(() => undefined));
    debouncer.current = d;
    return () => d.cancel();
  }, [qc, sample]);
  useQueries({
    queries: WATCHED.map((t) => ({
      queryKey: watchKey(t),
      // Runs only when the stream invalidates this topic's key.
      queryFn: () => {
        if (!sample) debouncer.current?.add(sectionsFor(t, latest.current));
        return Date.now();
      },
      initialData: 0,
      staleTime: Infinity,
      gcTime: Infinity,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
    })),
  });
  // Signed thumbnails last 15 minutes: refetch outputs when the first expires.
  const expires = payload?.sections.outputs?.data?.thumbs_expire_at ?? null;
  useEffect(() => {
    if (!expires || sample) return;
    const ms = Math.max(1000, Date.parse(expires) - Date.now() - 30_000);
    const t = setTimeout(() => void refreshSections(qc, sample, ['outputs'], statusLine).catch(() => undefined), ms);
    return () => clearTimeout(t);
  }, [expires, qc, sample]);
}
