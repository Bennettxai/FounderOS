import type { Page, Route } from '@playwright/test';
import type { GraphPayload } from '../../../src/graph/types';

/**
 * The Instrument's routes for the mocked API (B §13): the prefs
 * (`/instrument/prefs`), K6 (`/brain/events`), Replay (`/brain/replay`) and
 * the skill runs the card reads. Installed after mockApi, so they take
 * precedence. Deterministic: Replay's events are built from the payload's own
 * agents and pages with a seeded walk, and every K6 event the specs need is
 * fed through the stage's test API or the `events` stream here.
 */
export type InstrumentMockOptions = {
  /** FOS_INSTRUMENT on the server (the prefs answer). */
  instrument?: 'on' | 'off';
  calm?: boolean;
  showAll?: boolean;
  /** `off`: 503 brain_events_off (B-62). `live`: an open stream that sends `events` then stays quiet. */
  events?: 'off' | 'live';
  /** K6 frames the live stream sends at once. */
  stream?: Record<string, unknown>[];
  /** The brain payload Replay's history is built from. */
  replayFrom?: GraphPayload;
  /** Skill runs by slug (default: none, so the card says "Not run yet"). */
  runs?: Record<string, { items: { run_id: string; agent: { id: string; name: string }; at: string; ok: boolean | null; version: string; href: string }[]; total: number; last_at: string | null }>;
};

const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

/** A seeded walk (mulberry32), so Replay's history is the same every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seven days of K6 history over a payload's own agents and pages (reads and writes), oldest first. */
export function replayHistory(g: GraphPayload): { events: Record<string, unknown>[]; nodes: unknown[]; agents: unknown[]; truncated: boolean } {
  const to = Date.parse(g.meta.built_at);
  const from = to - 7 * 86_400_000;
  const agents = g.nodes.filter((n) => n.kind === 'agent');
  const pages = g.nodes.filter((n) => n.kind === 'knowledge_page');
  const r = rng(530);
  const events: Record<string, unknown>[] = [];
  for (let i = 0; i < 420 && agents.length && pages.length; i++) {
    const at = from + r() * (to - from);
    const a = agents[Math.floor(r() * agents.length)];
    const p = pages[Math.floor(r() * pages.length)];
    events.push({
      type: r() < 0.7 ? 'knowledge.read' : 'knowledge.write',
      at: new Date(at).toISOString(),
      agent_id: a.id,
      run_id: null,
      target: { node: p.id },
      ...(r() < 0.7 ? { op: 'search', count: 1 + Math.floor(r() * 4) } : { kind: 'session_commit' }),
    });
  }
  events.sort((x, y) => Date.parse(x.at as string) - Date.parse(y.at as string));
  return {
    events,
    nodes: pages.map((p) => ({ id: p.id, kind: 'document', department_id: p.data.department_id ?? null, modified_at: p.data.modified_at ?? null })),
    agents: agents.map((a) => ({ id: a.id, department_id: a.data.department_id ?? null, hired_at: null })),
    truncated: false,
  };
}

export async function instrumentRoutes(page: Page, o: InstrumentMockOptions = {}): Promise<{ puts: Record<string, unknown>[] }> {
  const prefs = { calm: o.calm ?? false, show_all_docs: o.showAll ?? false, last_level: null as string | null, instrument: o.instrument ?? 'on' };
  const puts: Record<string, unknown>[] = [];
  await page.route('**/api/v1/fos/instrument/prefs', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      puts.push(body);
      Object.assign(prefs, body);
    }
    return json(route, 200, prefs);
  });
  await page.route('**/api/v1/fos/brain/events**', async (route) => {
    if (o.events === 'off') return json(route, 503, { error: { code: 'unavailable', reason: 'brain_events_off', message: 'Live Brain events are off on this server.' } });
    const frames = (o.stream ?? []).map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
    // A long retry: the stream ends here and the browser waits an hour before asking again.
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body: `retry: 3600000\n: ok\n\n${frames}` });
  });
  await page.route('**/api/v1/fos/brain/replay**', async (route) =>
    o.replayFrom ? json(route, 200, replayHistory(o.replayFrom)) : json(route, 404, { error: { code: 'not_found', message: 'Not found' } }),
  );
  await page.route('**/api/v1/fos/skills/*/runs**', async (route) => {
    const slug = decodeURIComponent(new URL(route.request().url()).pathname.split('/').slice(-2)[0]);
    const r = o.runs?.[slug];
    return json(route, 200, { items: r?.items ?? [], next_cursor: null, stats: { d7: 0, d30: 0, total: r?.total ?? 0, last_at: r?.last_at ?? null, daily: [] } });
  });
  return { puts };
}
