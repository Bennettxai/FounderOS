// K6 behavioural checks (CONTRACTS K6, Brain events; B-63). Each check opens
// the member's own SSE stream, GET /api/v1/fos/brain/events, and validates
// every event frame against brain/events.json. The operations that cause
// events go through the Brain's ingest route, POST /api/v1/fos/brain/ingest/text
// (FounderOS's; the contract names the events, not how a server ingests).
//
//   K6.1  one fixture ingest gives ingest.* (one ingest_id, started first and
//         finished last), then knowledge.write, in that order.
//   K6.2  60 s with nothing happening gives no event (heartbeat comments
//         aren't events).
//   K6.3  60 documents ingested in one burst reach the graph in one refresh,
//         which gives exactly one graph.changed (added >= 60) and no node.*.
import { formatIssues } from './registry.ts';
import type { CheckContext, CheckFn, CheckOutcome } from './runner.ts';
import { Member, SESSION_COOKIE } from './member.ts';

const B = '/api/v1/fos/brain';

/** Timings; the runner's tests shorten them against stub servers. */
export const timing = {
  /** K6.2's idle window. */
  idleMs: 60_000,
  /** How long K6.1 and K6.3 wait for their events. */
  waitMs: 45_000,
  /** How long a check listens after its last expected event for strays. */
  settleMs: 3_000,
  /** How many documents K6.3 ingests. */
  burst: 60,
};

/** K6.1's fixture document. */
export const FIXTURE = {
  title: 'Conformance K6 fixture: onboarding',
  text: '# Onboarding\n\nDay one is the kickoff call. Day two is access to the shared drive. The retainer starts on the first of the month.\n',
};

export type K6Event = { type: string; [k: string]: unknown };

type Frame = { event: string; data: string };

/** The member's K6 stream: frames as they arrive, until close(). */
export class Stream {
  readonly events: Array<{ at: number; frame: Frame; body: K6Event | null }> = [];
  readonly invalid: string[] = [];
  status = 0;
  private ctl = new AbortController();
  private done: Promise<void> = Promise.resolve();
  private waiters: Array<() => void> = [];

  static async open(ctx: CheckContext): Promise<Stream> {
    const s = new Stream();
    const i = ctx.member.indexOf(':');
    const ws = ctx.member.slice(0, i);
    const session = ctx.member.slice(i + 1);
    const url = new URL(B.slice(1) + '/events', ctx.base.href.endsWith('/') ? ctx.base : new URL(ctx.base.href + '/'));
    const res = await fetch(url, {
      signal: s.ctl.signal,
      headers: {
        Accept: 'text/event-stream',
        'X-Workspace-ID': ws,
        Authorization: `Bearer ${session}`,
        Cookie: `${SESSION_COOKIE}=${encodeURIComponent(session)}`,
      },
    });
    s.status = res.status;
    if (res.status !== 200 || !res.body || !(res.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
      await res.body?.cancel().catch(() => undefined);
      return s;
    }
    s.done = s.read(res.body, ctx);
    return s;
  }

  private async read(body: ReadableStream<Uint8Array>, ctx: CheckContext): Promise<void> {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let f: Frame = { event: '', data: '' };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          if (line === '') {
            if (f.event || f.data) this.push(f, ctx);
            f = { event: '', data: '' };
          } else if (line.startsWith(':')) {
            // a comment (the heartbeat): not an event
          } else if (line.startsWith('event:')) {
            f.event = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            f.data += (f.data ? '\n' : '') + line.slice(5).replace(/^ /, '');
          }
        }
      }
    } catch {
      // aborted by close()
    }
  }

  private push(f: Frame, ctx: CheckContext): void {
    if (!f.event && !f.data) return;
    let body: K6Event | null = null;
    try {
      body = JSON.parse(f.data) as K6Event;
    } catch {
      this.invalid.push(`${f.event}: data isn't JSON`);
    }
    if (body) {
      const v = ctx.registry.validate('brain/events.json', body);
      if (!v.ok) this.invalid.push(`${f.event}: ${formatIssues(v.issues)}`);
      else if (body.type !== f.event) this.invalid.push(`frame named ${f.event} carries ${String(body.type)}`);
    }
    this.events.push({ at: Date.now(), frame: f, body });
    for (const w of this.waiters.splice(0)) w();
  }

  /** Waits until pred holds over the events so far, or ms pass. */
  async until(pred: (evs: K6Event[]) => boolean, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    for (;;) {
      if (pred(this.bodies())) return true;
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.waiters.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }

  bodies(): K6Event[] {
    return this.events.map((e) => e.body).filter((b): b is K6Event => b !== null);
  }

  async close(): Promise<void> {
    this.ctl.abort();
    await this.done;
  }
}

async function withStream(ctx: CheckContext, fn: (s: Stream, m: Member) => Promise<CheckOutcome>): Promise<CheckOutcome> {
  const s = await Stream.open(ctx);
  if (s.status !== 200) {
    await s.close();
    return { status: 'fail', detail: `GET ${B}/events answered ${s.status}, not an event stream` };
  }
  try {
    const out = await fn(s, Member.of(ctx));
    if (s.invalid.length) return { status: 'fail', detail: `frames that aren't K6:\n${s.invalid.slice(0, 10).join('\n')}` };
    return out;
  } finally {
    await s.close();
  }
}

async function ingest(m: Member, title: string, text: string): Promise<string | null> {
  const r = await m.call('POST', `${B}/ingest/text`, { title, text });
  if (r.status !== 201 && r.status !== 200) return `POST ${B}/ingest/text answered ${r.status}: ${r.text.slice(0, 200)}`;
  return null;
}

const isIngest = (e: K6Event) => e.type.startsWith('ingest.');

export const checks: Record<string, CheckFn> = {
  'K6.1': (ctx) =>
    withStream(ctx, async (s, m) => {
      const bad = await ingest(m, FIXTURE.title, FIXTURE.text);
      if (bad) return { status: 'fail', detail: bad };
      const ok = await s.until((evs) => evs.some((e) => e.type === 'knowledge.write') && evs.some((e) => e.type === 'ingest.finished'), timing.waitMs);
      await new Promise((r) => setTimeout(r, timing.settleMs));
      const evs = s.bodies().filter((e) => isIngest(e) || e.type === 'knowledge.write');
      const seq = evs.map((e) => e.type).join(', ');
      if (!ok) return { status: 'fail', detail: `no ingest.finished and knowledge.write within ${timing.waitMs / 1000} s; got: ${seq || 'nothing'}` };
      const ing = evs.filter(isIngest);
      const ids = new Set(ing.map((e) => e.ingest_id));
      if (ids.size !== 1) return { status: 'fail', detail: `${ids.size} ingest_ids for one ingest: ${seq}` };
      if (ing[0].type !== 'ingest.started' || ing[ing.length - 1].type !== 'ingest.finished') return { status: 'fail', detail: `ingest.* not started first and finished last: ${seq}` };
      const fin = ing[ing.length - 1];
      if (fin.done !== fin.total) return { status: 'fail', detail: `finished at ${String(fin.done)} of ${String(fin.total)}` };
      const lastIngest = evs.lastIndexOf(fin);
      const firstWrite = evs.findIndex((e) => e.type === 'knowledge.write');
      if (firstWrite < lastIngest) return { status: 'fail', detail: `knowledge.write came before the ingest finished: ${seq}` };
      const w = evs[firstWrite];
      if (w.kind !== 'ingest') return { status: 'fail', detail: `knowledge.write kind ${String(w.kind)}, want ingest` };
      return { status: 'pass', detail: seq };
    }),

  'K6.2': (ctx) =>
    withStream(ctx, async (s) => {
      // A check before this one may still be settling: give it a moment, and
      // judge only what arrives after.
      await new Promise((r) => setTimeout(r, timing.settleMs));
      const from = s.events.length;
      await new Promise((r) => setTimeout(r, timing.idleMs));
      const fired = s.events.slice(from);
      if (fired.length) return { status: 'fail', detail: `${fired.length} events while idle for ${timing.idleMs / 1000} s: ${fired.map((e) => e.frame.event).join(', ')}` };
      return { status: 'pass', detail: `no event in ${timing.idleMs / 1000} s idle` };
    }),

  'K6.3': (ctx) =>
    withStream(ctx, async (s, m) => {
      // The server's current graph is the baseline the refresh diffs against.
      const st = await m.call('GET', `${B}/state`);
      if (st.status !== 200) return { status: 'fail', detail: `GET ${B}/state answered ${st.status}` };
      await new Promise((r) => setTimeout(r, timing.settleMs));
      const from = s.events.length;
      const tag = Date.now().toString(36);
      for (let i = 0; i < timing.burst; i++) {
        const bad = await ingest(m, `Conformance K6.3 ${tag} ${i + 1}`, `Burst document ${i + 1} of ${timing.burst} (${tag}).`);
        if (bad) return { status: 'fail', detail: `document ${i + 1}: ${bad}` };
      }
      const after = () => s.bodies().slice(from);
      const ok = await s.until(() => after().some((e) => e.type === 'graph.changed'), timing.waitMs);
      await new Promise((r) => setTimeout(r, timing.settleMs));
      const graph = after().filter((e) => e.type === 'graph.changed');
      const nodes = after().filter((e) => e.type.startsWith('node.'));
      if (!ok) return { status: 'fail', detail: `no graph.changed within ${timing.waitMs / 1000} s of ${timing.burst} ingests; ${nodes.length} node.* events` };
      if (graph.length !== 1) return { status: 'fail', detail: `${graph.length} graph.changed events, want 1` };
      if (nodes.length) return { status: 'fail', detail: `${nodes.length} node.* events beside graph.changed` };
      if (typeof graph[0].added !== 'number' || graph[0].added < timing.burst) return { status: 'fail', detail: `graph.changed added ${String(graph[0].added)}, want at least ${timing.burst}` };
      return { status: 'pass', detail: `one graph.changed (added ${String(graph[0].added)}, removed ${String(graph[0].removed)})` };
    }),
};
