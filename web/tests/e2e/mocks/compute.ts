import type { Page, Route } from '@playwright/test';
import type { components } from '../../../src/api/schema';
import type { MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for M06's routes (docs/founderos/openapi/compute.yaml): a
 * small stateful registry. Lifecycle actions answer 412 with the statement
 * until the call carries the confirm token; Add a Mac shows its token once and
 * the machine starts Running after a few reads (its "first heartbeat"); the
 * viewer link renews at renew_at. The default is a fresh install: no
 * machines and FounderOS Compute not set up.
 *
 * mock-api.ts calls computeMock after its own route, so these routes win.
 */
type S = components['schemas'];
export type MockComputer = S['ComputeComputer'];
type Size = NonNullable<MockComputer['size']>;

export type ComputeMockOptions = {
  /** FounderOS Compute's state. Default not_set_up. */
  source?: S['ComputeSource']['state'];
  computers?: MockComputer[];
  /** The list fails with 502 (error state). */
  listError?: boolean;
  /** The sandbox list failed (partial). */
  sandboxError?: boolean;
  /** ms before the list answers (loading state). */
  delayMs?: number;
  /** Start answers 409 budget_exceeded with this sentence. */
  budgetRefusal?: string;
  /** ms from now to renew_at on each viewer link. Default 70 000 minus 5 min floors at 30 s. */
  renewInMs?: number;
  /** The viewer link's host is refused (502 viewer_host_refused). */
  badHost?: boolean;
  /** Reads of a new Mac before its first heartbeat lands. Default 2. */
  beatAfterReads?: number;
  /** Untagged machines on the account (the Import sheet). */
  importable?: S['ComputeImportItem'][];
  /** Resize can't change size live: allow_recreate makes a new copy. */
  resizeRestart?: boolean;
  /** Files under /workspace, by path. */
  files?: Record<string, string>;
};

/** Pass compute mock options through test.use({ apiOptions }). */
export function withCompute(compute: ComputeMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, compute } as MockApiOptions;
}

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const NOW = '2026-11-22T10:00:00Z';
const P = '/api/v1/fos/compute';

const allActions = (allowed: Partial<Record<string, string | null>>): S['ComputeActionAllowed'][] =>
  (['open', 'start', 'stop', 'restart', 'pause', 'resume', 'extend', 'resize', 'delete'] as const).map((a) => ({
    action: a,
    allowed: allowed[a] === null,
    reason: allowed[a] === null ? null : (allowed[a] ?? 'Not now.'),
  }));

/** A registry row with honest defaults; override what a test needs. */
export function mockComputer(o: Partial<MockComputer> & Pick<MockComputer, 'id' | 'name'>): MockComputer {
  const kind = o.kind ?? 'miosa_computer';
  const status = o.status ?? 'stopped';
  const c: MockComputer = {
    kind,
    role: 'general',
    status,
    status_text: { running: 'Running', stopped: 'Stopped', asleep: 'Asleep', waiting: 'Waiting for first heartbeat', offline: 'Offline', error: 'Error' }[status as string] ?? 'Making',
    provider_status: kind === 'own_machine' ? null : status === 'running' ? 'active' : status,
    status_reason: null,
    status_at: NOW,
    size: kind === 'own_machine' ? null : 'small',
    resources: null,
    template: kind === 'own_machine' ? null : 'miosa-desktop',
    region: null,
    provider_id: kind === 'own_machine' ? null : `cmp_${o.id}`,
    assigned: null,
    rate: kind === 'own_machine' ? { cents_per_hour: null, paused_cents_per_hour: null, text: 'Your Mac, no FounderOS charge', source: null, at: null } : { cents_per_hour: null, paused_cents_per_hour: null, text: 'Rate not given', source: null, at: null },
    ttl_expires_at: null,
    always_on: false,
    idle_stop_min: 30,
    auto_off: false,
    last_seen_at: null,
    worker_online: kind === 'own_machine' ? false : null,
    caps: [],
    bundle_version: null,
    self_check: null,
    platform: kind === 'own_machine' ? 'macos' : null,
    hostname: null,
    running_job_id: null,
    tags: [],
    superseded_by: null,
    created_by: { kind: 'user', id: 'user-e2e' },
    created_at: NOW,
    deleted_at: null,
    actions_allowed: [],
    ...o,
  };
  if (!o.actions_allowed) c.actions_allowed = allowedFor(c);
  return c;
}

function allowedFor(c: MockComputer): S['ComputeActionAllowed'][] {
  if (c.status === 'gone') return allActions({ delete: 'It was deleted.', resize: 'It was deleted.' });
  if (c.superseded_by) return allActions({ delete: null, resize: "It's the old copy a resize left behind." });
  if (c.kind === 'own_machine') return allActions({ open: "FounderOS can't show a Mac's screen yet.", start: 'Macs take work by pulling it.', stop: 'Macs take work by pulling it.', resize: "A Mac's size is its own hardware.", delete: null });
  if (c.kind === 'miosa_sandbox') {
    return allActions({
      resize: null,
      delete: null,
      open: 'Cloud sandboxes have no desktop.',
      start: 'Cloud sandboxes resume instead of starting.',
      stop: c.status === 'running' || c.status === 'asleep' ? null : 'Only a running or asleep sandbox can stop.',
      pause: c.status === 'running' ? null : 'Only a running sandbox can pause.',
      resume: c.status === 'asleep' || c.status === 'stopped' ? null : "It's already running.",
      extend: c.status === 'running' || c.status === 'asleep' ? null : 'Only a running or asleep sandbox can be extended.',
    });
  }
  const running = c.status === 'running';
  return allActions({
    resize: null,
    delete: null,
    open: running ? null : `This computer is ${c.status_text.toLowerCase()}. Start it to see its desktop here.`,
    start: running ? "It's already running." : null,
    stop: running ? null : "It's already stopped.",
    restart: running ? null : 'Only a running computer can restart.',
    pause: "FounderOS Compute can't pause a computer. Stop keeps its disk.",
    resume: 'Computers start instead of resuming.',
    extend: 'Only cloud sandboxes have a time to live.',
  });
}

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id, if-match',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-expose-headers': 'etag',
    vary: 'Origin',
  };
}

/** The files ETag (W13-17): the mock hashes size and bytes, as Go does. */
function etagOf(content: string): string {
  let h = 2166136261;
  for (let i = 0; i < content.length; i++) h = Math.imul(h ^ content.charCodeAt(i), 16777619) >>> 0;
  return `"${content.length.toString(16)}-${h.toString(16)}"`;
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(body) });
const fail = (route: Route, status: number, code: string, message: string, detail?: unknown) => json(route, { error: { code, message, detail, ref: 'e2e' } }, status);

export async function computeMock(page: Page, api: MockApi, opts: MockApiOptions & { compute?: ComputeMockOptions }) {
  const o = opts.compute ?? {};
  const state = {
    source: o.source ?? 'not_set_up',
    // A copy per test: actions change rows, and specs share their fixtures.
    computers: (o.computers ?? []).map((c) => structuredClone(c)),
    reads: new Map<string, number>(),
    viewers: 0,
    seq: 0,
    importable: [...(o.importable ?? [])],
    files: { ...(o.files ?? {}) } as Record<string, string>,
    history: new Map<string, S['ComputeHistoryItem'][]>(),
  };
  const log = (c: MockComputer, item: Omit<S['ComputeHistoryItem'], 'id' | 'at'>) => {
    const list = state.history.get(c.id) ?? [];
    list.unshift({ id: `h${++state.seq}`, at: new Date().toISOString(), ...item });
    state.history.set(c.id, list);
  };
  const source = (): S['ComputeSource'] => ({
    state: state.source,
    read_at: state.source === 'not_set_up' ? null : new Date(Date.now() - 12_000).toISOString(),
    setup: state.source === 'not_set_up' ? '/connections#miosa' : null,
    ...(state.source === 'error' ? { error: { message: 'HTTP 502 from the provider', request_id: 'req_e2e' } } : {}),
    ...(o.sandboxError ? { sandbox_error: { message: 'The sandbox list timed out', request_id: 'req_sbx' } } : {}),
  });
  const find = (id: string) => state.computers.find((c) => c.id === id);
  /** Without FounderOS Compute every cloud action is off, as the Go registry says. */
  const view = (c: MockComputer): MockComputer =>
    state.source === 'not_set_up' && c.kind !== 'own_machine'
      ? { ...c, rate: { ...c.rate, cents_per_hour: null, text: 'Rate not given' }, actions_allowed: c.actions_allowed.map((a) => ({ ...a, allowed: false, reason: "FounderOS Compute isn't set up." })) }
      : c;
  const set = (c: MockComputer, status: MockComputer['status']) => {
    log(c, { type: 'status', from: c.status, to: status, to_text: { running: 'Running', stopped: 'Stopped', asleep: 'Asleep', gone: 'Gone' }[status as string] ?? status, source: 'action' });
    c.status = status;
    c.status_text = { running: 'Running', stopped: 'Stopped', asleep: 'Asleep', gone: 'Gone' }[status as string] ?? c.status_text;
    c.provider_status = status === 'running' ? 'active' : status;
    c.actions_allowed = allowedFor(c);
  };
  const statement = (c: MockComputer, action: string, extra?: Record<string, unknown>): S['ComputeConfirmDetail'] => {
    const rate = c.rate.cents_per_hour;
    const rateLine = rate === null ? "FounderOS bills it by the hour while it runs; it hasn't reported this one's rate." : `Billed at ${c.rate.text} while it runs.`;
    const lines: Record<string, string[]> = {
      start: [rateLine],
      resume: [rateLine],
      restart: ['Anything running on it is interrupted. It keeps billing while it runs.'],
      stop: ["It keeps its disk. Running processes and memory are lost. Billing stops until it's started again."],
      pause: ['It keeps its disk and memory and can be resumed. Paused sandboxes bill a small storage rate.'],
      extend: ['Its time to live is reset to 4 hours from now.', rateLine],
      resize: ['Rate not given.'],
      delete: ["It's deleted with its disk. This can't be undone."],
    };
    const label = action[0].toUpperCase() + action.slice(1);
    return {
      title: action === 'resize' ? `Resize ${c.name} to ${String(extra?.size)}?` : `${label} ${c.name}?`,
      lines: [...(lines[action] ?? [rateLine]), ...(action === 'resize' && extra?.allow_recreate ? ["If it can't change size live, FounderOS makes a new copy from its disk with a new id. The old copy stays paused and bills storage until you delete it."] : [])],
      confirm_label: label,
      danger: action === 'delete',
      estimate_cents: rate,
      rate_cents_per_hour: rate,
      rate_text: c.rate.text,
      budget_line: null,
      confirm_token: `tok-${action}-${c.id}`,
      expires_at: '2099-01-01T00:00:00Z',
    };
  };
  const summary = (): S['ComputeSummary'] => {
    const cloud = state.computers.filter((c) => c.kind !== 'own_machine');
    const running = cloud.filter((c) => c.status === 'running');
    const known = running.filter((c) => c.rate.cents_per_hour !== null);
    const macs = state.computers.filter((c) => c.kind === 'own_machine' && c.status !== 'gone');
    const notSet = state.source === 'not_set_up';
    return {
      running: running.length,
      asleep: cloud.filter((c) => c.status === 'asleep').length,
      stopped: cloud.filter((c) => c.status === 'stopped').length,
      macs_online: macs.filter((c) => c.status === 'running').length,
      macs_total: macs.length,
      burn_cents_per_hour: notSet || known.length === 0 ? null : known.reduce((a, c) => a + (c.rate.cents_per_hour ?? 0), 0),
      unknown_rate_count: notSet ? 0 : running.length - known.length,
      source: source(),
    };
  };
  const detail = (c: MockComputer): S['ComputeComputerDetail'] => ({
    ...view(c),
    worker:
      c.kind === 'own_machine' || c.role === 'studio_worker'
        ? { token: { hint: '4f2a', created_at: NOW, last_used_at: null }, online: c.status === 'running', beats: [], caps: c.caps, failing: [], bundle_version: c.bundle_version }
        : null,
    preview_urls: [],
    superseded_by_name: c.superseded_by ? (find(c.superseded_by)?.name ?? null) : null,
  });
  const catalog: S['ComputeCatalog'] = {
    sizes: (['xs', 'small', 'medium', 'large', 'xl'] as const).map((id, i) => ({
      id,
      sandbox: { cpu_count: 2 ** i, memory_mb: 2048 * 2 ** i, disk_gb: [10, 10, 20, 40, 80][i] },
      computer: null,
    })),
    templates: { computer: ['miosa-desktop', 'miosa-sandbox'], sandbox: ['miosa-sandbox', 'nextjs', 'nextjs-postgres', 'fastapi-auth', 'static-html'] },
    ttl_choices: [3600, 14400, 86400],
    presets: [
      { id: 'light', label: 'Light', size: 'small' },
      { id: 'standard', label: 'Standard', size: 'medium' },
      { id: 'heavy', label: 'Heavy render', size: 'large' },
    ],
    rates: { miosa_computer: { xs: null, small: null, medium: null, large: null, xl: null }, miosa_sandbox: { xs: null, small: 8, medium: null, large: null, xl: null } },
    rate_texts: {
      miosa_computer: { xs: 'Rate not given', small: 'Rate not given', medium: 'Rate not given', large: 'Rate not given', xl: 'Rate not given' },
      miosa_sandbox: { xs: 'Rate not given', small: '8 credits/h (about $0.08/h)', medium: 'Rate not given', large: 'Rate not given', xl: 'Rate not given' },
    },
    source: { state: 'fake', read_at: NOW, setup: null },
  };

  // The exec stream (§5.2) with PTY semantics like the Go fake's (W13-14): a
  // prompt, raw keys echoed, Backspace erases, Enter runs the line; echo and
  // `stty size` (rows and columns from the last resize frame) answer.
  await page.routeWebSocket(/\/api\/v1\/fos\/compute\/computers\/[^/]+\/exec\/stream/, (ws) => {
    let line = '';
    let size = { cols: 80, rows: 24 };
    const out = (data: string) => ws.send(JSON.stringify({ type: 'stdout', data }));
    const run = (cmd: string) => {
      if (cmd === 'exit') {
        ws.send(JSON.stringify({ type: 'exit', code: 0 }));
        ws.send(JSON.stringify({ type: 'close' }));
        return;
      }
      if (cmd === 'stty size') out(`${size.rows} ${size.cols}\r\n`);
      else if (cmd.startsWith('echo ')) out(`${cmd.slice(5)}\r\n`);
      else if (cmd) out(`ran: ${cmd}\r\n`);
      out('$ ');
    };
    ws.onMessage((m) => {
      const f = JSON.parse(String(m)) as { type: string; data?: string; cols?: number; rows?: number };
      // Every client frame is recorded as a WS call, so tests can read stdin and resize.
      api.calls.push({ method: 'WS', url: new URL(ws.url()), headers: {}, body: f });
      if (f.type === 'close') {
        ws.send(JSON.stringify({ type: 'close' }));
        return;
      }
      if (f.type === 'resize') {
        size = { cols: f.cols ?? size.cols, rows: f.rows ?? size.rows };
        return;
      }
      if (f.type !== 'stdin') return;
      for (const ch of f.data ?? '') {
        if (ch === '\r' || ch === '\n') {
          out('\r\n');
          const cmd = line.trim();
          line = '';
          run(cmd);
        } else if (ch === '\x7f') {
          if (line) {
            line = line.slice(0, -1);
            out('\b \b');
          }
        } else if (ch >= ' ') {
          line += ch;
          out(ch);
        }
      }
    });
    out('$ ');
  });

  await page.route(`${API_URL}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (req.method() === 'OPTIONS' || (!path.startsWith(P) && !path.startsWith('/api/v1/fos-fake/'))) return route.fallback();
    let body: Record<string, unknown>;
    try {
      body = (req.postDataJSON() as Record<string, unknown>) ?? {};
    } catch {
      body = {};
    }
    api.calls.push({ method: req.method(), url, headers: req.headers(), body });
    const m = req.method();
    if (m === 'GET' && path.startsWith('/api/v1/fos-fake/miosa/desktop/')) {
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: `<p>Fake desktop ${path.split('/').pop()}</p>` });
    }
    if (m === 'GET' && path === `${P}/computers`) {
      if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
      if (o.listError) return fail(route, 502, 'miosa_error', "FounderOS Compute didn't answer: HTTP 502 from the provider.");
      const kind = url.searchParams.get('kind');
      return json(route, { items: state.computers.filter((c) => !kind || c.kind === kind).map(view), next_cursor: null, source: source() });
    }
    if (m === 'GET' && path === `${P}/summary`) return json(route, summary());
    if (m === 'GET' && path === `${P}/catalog`) return json(route, catalog);
    if (m === 'GET' && path === `${P}/import`) return json(route, { items: state.importable, source: source() });
    if (m === 'POST' && path === `${P}/import`) {
      const ids = (body.provider_ids as string[] | undefined) ?? [];
      const picked = state.importable.filter((i) => ids.includes(i.provider_id));
      if (picked.length !== ids.length || !ids.length) return fail(route, 400, 'invalid_provider_ids', "That machine can't be imported.");
      state.importable = state.importable.filter((i) => !ids.includes(i.provider_id));
      const imported = picked.map((i) => {
        const c = mockComputer({ id: `imp-${++state.seq}`, name: i.name, kind: i.kind, status: i.status, provider_id: i.provider_id, size: i.size as Size });
        state.computers.push(c);
        return c;
      });
      return json(route, { imported });
    }
    if (m === 'POST' && path === `${P}/computers`) {
      if (!req.headers()['idempotency-key']) return fail(route, 400, 'idempotency_key_required', 'Send an Idempotency-Key when making a computer.');
      const kind = body.kind as MockComputer['kind'];
      const name = String(body.name ?? '').trim();
      const size = String(body.size ?? 'small') as Size;
      const tok = `tok-create-${name}-${size}`;
      if (body.confirm_token !== tok) {
        const lines = kind === 'miosa_sandbox' ? [`${String(body.template ?? 'miosa-sandbox')}, ${size}, live for 4 hours unless extended.`] : [`${String(body.template ?? 'miosa-desktop')}, ${size}.`];
        lines.push(size === 'small' && kind === 'miosa_sandbox' ? 'A small sandbox on this account bills 8 credits/h (about $0.08/h).' : `No ${size} machine on this account has reported a rate yet.`);
        const d: S['ComputeConfirmDetail'] = { title: `Make ${name}?`, lines, confirm_label: 'Make it', danger: false, estimate_cents: null, rate_cents_per_hour: null, rate_text: 'Rate not given', budget_line: null, confirm_token: tok, expires_at: '2099-01-01T00:00:00Z' };
        return fail(route, 412, 'confirm_required', lines.join(' '), d);
      }
      const c = mockComputer({ id: `new-${++state.seq}`, name, kind, status: 'making', size, tags: (body.tags as string[] | undefined) ?? [] });
      c.status_text = 'Making';
      state.computers.push(c);
      state.reads.set(c.id, 0);
      log(c, { type: 'action', action: 'create', actor: { kind: 'user', id: 'user-e2e', label: 'Ada Founder' }, state: 'done' });
      return json(route, c, 201);
    }
    if (m === 'GET' && path === `${P}/picker`) {
      const options: S['ComputePickerOption'][] = [
        { id: 'any', name: 'Any free machine', kind: null, status: null, status_text: '', rate_text: '', takes_work: true, reason: null, caps: [] },
        ...state.computers.map((c) => ({ id: c.id, name: c.name, kind: c.kind, status: c.status, status_text: c.status_text, rate_text: c.rate.text, takes_work: c.status === 'running', reason: c.status === 'running' ? null : c.status_text, caps: c.caps })),
      ];
      return json(route, { options, source: source() });
    }
    if (m === 'POST' && path === `${P}/machines`) {
      const name = String(body.name ?? '').trim();
      if (!name) return fail(route, 400, 'invalid_name', 'A name is 1 to 60 characters.');
      const role = body.role ?? 'general';
      if (role !== 'general' && role !== 'studio_worker') return fail(route, 400, 'invalid_role', 'A role is general or studio_worker.');
      const c = mockComputer({ id: `mac-${++state.seq}`, name, kind: 'own_machine', role, status: 'waiting', assigned: { kind: 'person', id: 'user-e2e', label: 'Owner' } });
      state.computers.push(c);
      state.reads.set(c.id, 0);
      return json(route, { computer: c, token: `fosw_e2e${'0'.repeat(24)}_secret-shown-once-${state.seq}`, install: { api_url: 'http://127.0.0.1:8801', reachable: false, command: 'curl -fsSL http://127.0.0.1:8801/api/v1/fos-worker/install.sh | sh' } }, 201);
    }
    const one = path.match(/^\/api\/v1\/fos\/compute\/computers\/([^/]+)(\/.*)?$/);
    if (one) {
      const c = find(decodeURIComponent(one[1]));
      if (!c) return fail(route, 404, 'not_found', 'Not found.');
      const rest = one[2] ?? '';
      if (m === 'GET' && rest === '') {
        if (state.reads.has(c.id)) {
          const n = (state.reads.get(c.id) ?? 0) + 1;
          state.reads.set(c.id, n);
          if (n >= (o.beatAfterReads ?? 2) && c.status === 'waiting') {
            c.status = 'running';
            c.status_text = 'Running';
            c.worker_online = true;
            c.last_seen_at = new Date().toISOString();
          }
          if (n >= 2 && c.status === 'making') set(c, 'running');
        }
        return json(route, detail(c));
      }
      if (m === 'DELETE' && rest === '') {
        if (!req.headers()['idempotency-key']) return fail(route, 400, 'idempotency_key_required', 'Send an Idempotency-Key with every delete.');
        if (c.status === 'gone') return fail(route, 409, 'state_conflict', 'It was deleted.');
        if (body.confirm_token !== `tok-delete-${c.id}`) return fail(route, 412, 'confirm_required', "It's deleted with its disk. This can't be undone.", statement(c, 'delete'));
        set(c, 'gone');
        c.deleted_at = new Date().toISOString();
        c.actions_allowed = allowedFor(c);
        return json(route, { action_id: `act-${++state.seq}` }, 202);
      }
      if (m === 'PUT' && rest === '/assignment') {
        const kind = body.kind as 'none' | 'agent' | 'studio' | 'person';
        const label = kind === 'studio' ? 'Studio' : kind === 'person' ? 'Ada Founder' : kind === 'agent' ? 'An agent' : '';
        c.assigned = kind === 'none' ? null : { kind, id: (body.id as string | null) ?? null, label };
        return json(route, view(c));
      }
      if (m === 'GET' && rest === '/history') return json(route, { items: state.history.get(c.id) ?? [], next_cursor: null });
      if (m === 'GET' && rest === '/files') {
        if (c.status !== 'running') return fail(route, 409, 'not_live', 'Wake it first.');
        const dir = (url.searchParams.get('path') ?? '/workspace').replace(/\/$/, '');
        const seen = new Map<string, S['ComputeFileEntry']>();
        for (const [p, content] of Object.entries(state.files)) {
          if (!p.startsWith(`${dir}/`)) continue;
          const rel = p.slice(dir.length + 1);
          const top = rel.split('/')[0];
          const isDir = rel.includes('/');
          seen.set(top, { name: top, path: `${dir}/${top}`, size: isDir ? 0 : content.length, is_dir: isDir, modified_at: null });
        }
        return json(route, { path: dir, items: [...seen.values()].sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name)) });
      }
      if (m === 'GET' && rest === '/files/content') {
        const p = url.searchParams.get('path') ?? '';
        if (!(p in state.files)) return fail(route, 404, 'not_found', 'Not found.');
        return route.fulfill({ status: 200, headers: { ...cors(route), 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${p.split('/').pop()}"`, etag: etagOf(state.files[p]!) }, body: state.files[p] });
      }
      if (m === 'PUT' && rest === '/files/content') {
        const p = url.searchParams.get('path') ?? '';
        const raw = req.postData() ?? '';
        // W13-17: If-Match refuses a save over a change made underneath; none keeps M02's plain upload.
        const want = req.headers()['if-match'];
        const current = p in state.files ? etagOf(state.files[p]!) : 'new';
        if (want && want !== current) return fail(route, 409, 'file_changed', 'This file changed since you opened it.', { current_etag: current });
        state.files[p] = raw;
        return route.fulfill({ status: 201, headers: { ...cors(route), 'content-type': 'application/json', etag: etagOf(raw) }, body: JSON.stringify({ path: p, size: raw.length, etag: etagOf(raw) }) });
      }
      if (m === 'GET' && rest === '/viewer') {
        if (c.status !== 'running') return fail(route, 409, 'not_live', `This computer is ${c.status_text.toLowerCase()}. Start it to see its desktop here.`);
        if (o.badHost) return fail(route, 502, 'viewer_host_refused', "FounderOS Compute sent a desktop link on a host FounderOS doesn't allow (desktop.evil.example).");
        const n = ++state.viewers;
        const renew = new Date(Date.now() + (o.renewInMs ?? 30_000)).toISOString();
        return json(route, { url: `${API_URL}/api/v1/fos-fake/miosa/desktop/${c.id}?link=${n}`, host: '127.0.0.1', expires_at: new Date(Date.now() + 70_000).toISOString(), renew_at: renew });
      }
      const act = rest.match(/^\/actions\/(\w+)$/);
      if (m === 'POST' && act) {
        const action = act[1];
        const allowed = c.actions_allowed.find((a) => a.action === action);
        if (!allowed?.allowed) return fail(route, 409, 'state_conflict', allowed?.reason ?? 'Not now.');
        if (action === 'start' && o.budgetRefusal) return fail(route, 409, 'budget_exceeded', o.budgetRefusal);
        if (!req.headers()['idempotency-key']) return fail(route, 400, 'idempotency_key_required', 'Send an Idempotency-Key with every action.');
        if (body.confirm_token !== `tok-${action}-${c.id}`) return fail(route, 412, 'confirm_required', statement(c, action, body).lines.join(' '), statement(c, action, body));
        if (action === 'resize') {
          const size = String(body.size) as Size;
          if (o.resizeRestart && !body.allow_recreate) return fail(route, 409, 'state_conflict', "It can't change size while it runs. Allow a new copy to resize it.");
          if (o.resizeRestart) {
            const left = mockComputer({ ...c, id: `${c.id}-old`, name: `${c.name} (old copy)`, status: 'asleep', status_text: 'Asleep', provider_status: 'paused', superseded_by: c.id, actions_allowed: undefined as never });
            left.actions_allowed = allowedFor(left);
            state.computers.push(left);
            c.provider_id = `${c.provider_id ?? c.id}-v2`;
          }
          c.size = size;
          log(c, { type: 'action', action: 'resize', actor: { kind: 'user', id: 'user-e2e', label: 'Ada Founder' }, state: 'done' });
          return json(route, { action_id: `act-${++state.seq}`, computer: view(c) }, 202);
        }
        const to: Record<string, MockComputer['status']> = { start: 'running', resume: 'running', restart: 'running', stop: 'stopped', pause: 'asleep' };
        if (to[action]) set(c, to[action]);
        log(c, { type: 'action', action, actor: { kind: 'user', id: 'user-e2e', label: 'Ada Founder' }, state: 'done' });
        return json(route, { action_id: `act-${++state.seq}`, computer: c }, 202);
      }
      if (m === 'POST' && rest === '/token') return json(route, { token: `fosw_e2e${'0'.repeat(24)}_rotated-${++state.seq}`, hint: 'r0t8' }, 201);
      if (m === 'DELETE' && rest === '/token') {
        if (c.kind === 'own_machine') c.status = 'gone';
        return route.fulfill({ status: 204, headers: cors(route) });
      }
      if (m === 'PATCH' && rest === '') {
        if (c.status === 'gone') return fail(route, 409, 'state_conflict', "It was deleted, so it can't change.");
        Object.assign(c, body);
        return json(route, c);
      }
    }
    api.unmocked.push(`${m} ${path}`);
    return fail(route, 501, 'e2e_unmocked', 'This call has no e2e mock');
  });
}
