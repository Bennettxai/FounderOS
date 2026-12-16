import type { Page, Route, WebSocketRoute } from '@playwright/test';

/**
 * The e2e stand-in for Terminals (T): the Go routes under
 * /api/v1/fos/terminals (docs/founderos/openapi/terminals.yaml) and a fake
 * window.fos.term, the FounderOS app's bridge to the PTY daemon
 * (desktop/src/preload/fos-types.ts). The fake is an in-page shell: input is
 * echoed, `echo X` prints X, every output has a seq, and the test drives
 * status and endings through window.__term. Call it after mockApi with
 * withW13({electron: true, operator: ...}), so window.fos exists first.
 *
 * Like Electron main, the fake posts a local session row to Go for every
 * shell it opens (T-36). Cloud sessions (T-37) run on M06's exec stream with
 * `?session=<id>`; this mock answers those streams the way Go does over the
 * MIOSA fake: without `tmux` the first frame is compute.NoTmuxNotice and a
 * drop ends the shell; with it, a new stream for the same session redraws
 * the same shell (tmux new -A). `exec.drop(id)` drops a session's streams.
 */

export type TerminalsMockOptions = {
  projects?: Array<Record<string, unknown>>;
  workspaces?: Array<Record<string, unknown>>;
  /** Install window.fos.term. Default true. */
  bridge?: boolean;
  /** The cloud machines have tmux (T-37). Default false, as on the MIOSA fake. */
  tmux?: boolean;
  /** GET /scripted answers terminal.Scripted's transcript (a demo workspace, T-48). Default: 404, this Mac's shell is the real one. */
  scripted?: boolean;
  /** Project ids whose DELETE Go refuses as another Mac's (403 other_machine). */
  otherMachine?: string[];
};

/** compute.NoTmuxNotice, exactly. */
export const NO_TMUX = '\r\nThis machine has no tmux, so if the connection drops this terminal ends.\r\n';

/** terminal.Scripted's transcript (desktop/backend-go/internal/founderos/terminal), as GET /scripted serves it. */
export const SCRIPTED = {
  prompt: 'pinecrest@studio ~ % ',
  lines: [
    { line: 'date', output: 'Tue Nov 25 10:00:00 PST 2026' },
    { line: 'echo $SHELL', output: '/bin/zsh' },
    {
      line: 'git status',
      output: 'On branch main\nnothing to commit, working tree clean',
    },
    { line: 'ls', output: 'Briefs  Clients  Footage  Notes  Scripts' },
    { line: 'pwd', output: '/Users/pinecrest' },
    { line: 'whoami', output: 'pinecrest' },
  ],
  unknown: 'zsh: command not found: {command}',
};

const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

/** terminals.MoveCommands: clone or fetch the remote, then check out the branch. */
export function moveCommands(remote: string, branch: string): string[] {
  const name =
    remote
      .replace(/\/+$/, '')
      .split('/')
      .pop()!
      .replace(/\.git$/, '') || 'repo';
  const dir = `$HOME/work/${quote(name)}`;
  return [
    'mkdir -p "$HOME/work"',
    `if [ -d ${dir}/.git ]; then git -C ${dir} fetch origin ${quote(branch)}; else git clone ${quote(remote)} ${dir}; fi`,
    `cd ${dir} && git checkout ${quote(branch)} && git pull --ff-only origin ${quote(branch)}`,
  ];
}

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id, if-match',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    vary: 'Origin',
  };
}

function installTermBridge(apiUrl: string) {
  // The app's own window only, never an embedded page.
  if (window !== window.top) return;
  type L<T> = Set<(e: T) => void>;
  const out: L<{ id: string; seq: number; data: string }> = new Set();
  const exits: L<{ id: string; code: number | null; reason: string }> = new Set();
  const statuses: L<{ id: string; status: string; at: number }> = new Set();
  const notices: L<{ id: string; notice: string }> = new Set();
  const portsL: L<unknown[]> = new Set();
  let portList: unknown[] = [];
  const attached = new Map<string, number>();
  const snapshots = new Map<string, string>();
  const calls: { fn: string; args: unknown[] }[] = [];
  type Sess = {
    id: string;
    seq: number;
    screen: string;
    status: string;
    exited: boolean;
    endedReason: string | null;
    startedAt: number;
    title: string;
    presetId: string | null;
    line: string;
    workspaceId: string | null;
  };
  const sessions = new Map<string, Sess>();
  let n = 0;
  const emit = (s: Sess, data: string) => {
    s.seq++;
    s.screen += data;
    out.forEach((l) => l({ id: s.id, seq: s.seq, data }));
  };
  const open = (title = 'Terminal', presetId: string | null = null, workspaceId: string | null = null) => {
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const s: Sess = {
      id,
      seq: 0,
      screen: '',
      status: 'idle',
      exited: false,
      endedReason: null,
      startedAt: Date.now(),
      title,
      presetId,
      line: '',
      workspaceId,
    };
    sessions.set(id, s);
    setTimeout(() => emit(s, 'fake-shell $ '), 0);
    // As Electron main does (T-36): the session's row in Go, with its daemon id.
    void fetch(`${apiUrl}/api/v1/fos/terminals/sessions`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        transport: 'local',
        daemon_session_id: id,
        title,
        ...(workspaceId ? { term_workspace_id: workspaceId } : {}),
      }),
    }).catch(() => undefined);
    return s;
  };
  // T-27: the project's scripts as the resolver would read them; a test changes them with __term.setScripts.
  let scripts: {
    phase: string;
    command: string;
    file: string;
    cwd?: string;
  }[] = [
    { phase: 'setup', command: 'npm ci', file: '.paradev/config.toml' },
    {
      phase: 'setup',
      command: 'cp .env.example .env.local',
      file: '.paradev/config.toml',
    },
    { phase: 'run', command: 'npm run dev -- --port 4100', file: 'orca.yaml' },
  ];
  const approvals = new Set<string>();
  // T-41: "Import from other tools", as main answers it. A test sets the
  // preview (or main's error) with __term.setImport; commit, like main,
  // takes only ids from the last preview and answers Go's counts.
  type ImportAnswer = { preview: { sources: unknown[] }; rows: { id: string }[] };
  let importAnswer: ImportAnswer | { error: string } = { preview: { sources: [] }, rows: [] };
  let importResult: unknown = { created: {}, updated: {}, restored: {}, skipped: 0 };
  let importLast: ImportAnswer | null = null;
  const remote = (channel: string, msg: string) => new Error(`Error invoking remote method '${channel}': Error: ${msg}`);
  const digest = async () => {
    const canon = JSON.stringify(scripts.map((c) => [c.phase, c.file, c.cwd ?? '', c.command]));
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canon));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  const rec = (fn: string, ...args: unknown[]) => calls.push({ fn, args });
  const info = (s: Sess) => ({ id: s.id, pid: 1000 + Number(s.id.slice(-4)), workspaceId: s.workspaceId, presetId: s.presetId, harnessSessionId: null, title: s.title, status: s.status, exited: s.exited, endedReason: s.endedReason, exitCode: null, startedAt: s.startedAt });
  const term = {
    available: async () => (rec('available'), { ok: true }),
    open: async (o: { workspaceId?: string }) => (rec('open', o), { sessionId: open('Terminal', null, o?.workspaceId ?? null).id }),
    attach: async (id: string) => {
      rec('attach', id);
      const s = sessions.get(id);
      if (!s) throw new Error("That terminal isn't running.");
      attached.set(id, (attached.get(id) ?? 0) + 1);
      snapshots.set(id, s.screen);
      return { snapshot: s.screen, seq: s.seq };
    },
    detach: async (id: string) => {
      rec('detach', id);
      attached.set(id, Math.max(0, (attached.get(id) ?? 0) - 1));
    },
    input: async (id: string, data: string) => {
      rec('input', id, data);
      const s = sessions.get(id);
      if (!s || s.exited) return;
      for (const ch of data) {
        if (ch === '\r') {
          const m = /^echo (.*)$/.exec(s.line);
          emit(s, `\r\n${m ? `${m[1]}\r\n` : ''}fake-shell $ `);
          s.line = '';
        } else {
          s.line += ch;
          emit(s, ch);
        }
      }
    },
    resize: async (id: string, c: number, r: number) => void rec('resize', id, c, r),
    focus: async (id: string) => void rec('focus', id),
    kill: async (id: string) => {
      rec('kill', id);
      (window as unknown as { __term: { end(id: string, r: string): void } }).__term.end(id, 'exit');
    },
    list: async () => [...sessions.values()].map(info),
    presets: async () => [
      { id: 'claude', label: 'Claude Code', command: 'claude', promptTransport: 'argument', canResume: true, canFork: true, installed: true },
      { id: 'codex', label: 'Codex', command: 'codex', promptTransport: 'argument', canResume: true, canFork: true, installed: false },
    ],
    launch: async (o: { presetId: string; confirmBinary?: string }) => {
      rec('launch', o);
      // S H5: a test sets __termBinaryChanged to the harness's new realpath;
      // main answers needsConfirm until the launch confirms that exact path.
      const changed = (window as unknown as { __termBinaryChanged?: string }).__termBinaryChanged;
      if (changed && o.confirmBinary !== changed) return { needsConfirm: changed, reason: 'claude now resolves to a different file. Confirm it before FounderOS launches it.' };
      const s = open(o.presetId === 'claude' ? 'Claude Code' : o.presetId, o.presetId, (o as { workspaceId?: string }).workspaceId ?? null);
      return { sessionId: s.id, display: 'fake' };
    },
    worktrees: {
      // T-38: main's count of unpushed commits; a test sets __termPending.
      pending: async (id: string) => (
        rec('pending', id),
        (window as unknown as { __termPending?: unknown }).__termPending ?? {
          changedFiles: 0,
          unpushedCommits: 0,
        }
      ),
      pull: async (o: { projectId: string; branch: string; into: string }) => {
        rec('pull', o);
        const w = {
          id: `00000000-0000-4000-9000-${String(++n).padStart(12, '0')}`,
          project_id: o.projectId,
          kind: o.into === 'checkout' ? 'local' : 'worktree',
          path: o.into === 'checkout' ? '/Users/e2e/code/app' : `/Users/e2e/FounderOS/worktrees/app/${o.branch}`,
          branch: o.branch,
          name: o.branch,
          archived_at: null,
        };
        return { ok: true, workspace: w };
      },
    },
    scripts: {
      preview: async (projectId: string) => {
        rec('scripts.preview', projectId);
        const sha256 = await digest();
        return {
          sha256,
          approved: approvals.has(`${projectId}:${sha256}`),
          family: 'paradev-toml',
          sources: [...new Set(scripts.map((c) => c.file))],
          commands: scripts.map((c) => ({ ...c })),
          problems: [],
        };
      },
      // As main does: only the digest of the commands as they are now.
      approve: async (projectId: string, sha256: string) => {
        rec('scripts.approve', projectId, sha256);
        if (sha256 !== (await digest())) throw new Error('The commands changed since you looked. Review them again.');
        approvals.add(`${projectId}:${sha256}`);
        return { approved: true };
      },
      run: async (workspaceId: string, phase: string) => {
        rec('scripts.run', workspaceId, phase);
        const sha256 = await digest();
        if (![...approvals].some((a) => a.endsWith(`:${sha256}`))) return { ok: false, reason: 'not_approved', sha256 };
        const s = open('Scripts', null, workspaceId);
        setTimeout(
          () =>
            emit(
              s,
              scripts
                .filter((c) => c.phase === phase)
                .map((c) => `running: ${c.command}\r\n`)
                .join(''),
            ),
          0,
        );
        return { ok: true, sessionId: s.id };
      },
    },
    resume: async (id: string) => (rec('resume', id), { sessionId: open('Resumed').id, display: 'fake' }),
    fork: async (id: string) => (rec('fork', id), { sessionId: open('Forked').id, display: 'fake' }),
    ports: {
      list: async () => portList,
      visible: async (v: boolean) => void rec('ports-visible', v),
      kill: async (pid: number) => (rec('ports-kill', pid), { killed: pid, command: 'node' }),
    },
    registerMachine: async () => (rec('registerMachine'), { ok: true }),
    import: {
      preview: async () => {
        rec('import.preview');
        if ('error' in importAnswer) throw remote('fos:import:preview', importAnswer.error);
        importLast = JSON.parse(JSON.stringify(importAnswer)) as ImportAnswer;
        return JSON.parse(JSON.stringify(importAnswer)) as ImportAnswer;
      },
      commit: async (rowIds: string[]) => {
        rec('import.commit', rowIds);
        if (!importLast || !Array.isArray(rowIds) || !rowIds.every((id) => importLast!.rows.some((r) => r.id === id))) throw remote('fos:import:commit', 'Preview the import again, then save.');
        if ((importResult as { error?: string }).error) throw remote('fos:import:commit', (importResult as { error: string }).error);
        importLast = null;
        return JSON.parse(JSON.stringify(importResult)) as unknown;
      },
    },
    quitCompletely: async () => {
      rec('quitCompletely');
      for (const s of sessions.values()) (window as unknown as { __term: { end(id: string, r: string): void } }).__term.end(s.id, 'killed');
    },
    onOutput: (cb: (e: { id: string; seq: number; data: string }) => void) => (out.add(cb), () => out.delete(cb)),
    onExit: (cb: (e: { id: string; code: number | null; reason: string }) => void) => (exits.add(cb), () => exits.delete(cb)),
    onStatus: (cb: (e: { id: string; status: string; at: number }) => void) => (statuses.add(cb), () => statuses.delete(cb)),
    onNotice: (cb: (e: { id: string; notice: string }) => void) => (notices.add(cb), () => notices.delete(cb)),
    onPorts: (cb: (p: unknown[]) => void) => (portsL.add(cb), () => portsL.delete(cb)),
  };
  const w = window as unknown as { fos?: Record<string, unknown>; __term: unknown };
  w.fos = { ...(w.fos ?? {}), term };
  w.__term = {
    calls,
    ids: () => [...sessions.keys()],
    attached: (id: string) => attached.get(id) ?? 0,
    lastSnapshot: (id: string) => snapshots.get(id) ?? '',
    alive: (id: string) => !!sessions.get(id) && !sessions.get(id)!.exited,
    print(id: string, text: string) {
      const s = sessions.get(id);
      if (s) emit(s, text);
    },
    setScripts(next: typeof scripts) {
      scripts = next;
    },
    /** T-41: what fos:import:preview answers (or the error main throws), and what commit answers. */
    setImport(answer: ImportAnswer | { error: string }, result?: unknown) {
      importAnswer = answer;
      if (result !== undefined) importResult = result;
    },
    setPorts(p: unknown[]) {
      portList = p;
      portsL.forEach((l) => l(p));
    },
    status(id: string, status: string) {
      const s = sessions.get(id);
      if (s) s.status = status;
      statuses.forEach((l) => l({ id, status, at: Date.now() }));
    },
    end(id: string, reason: string) {
      const s = sessions.get(id);
      if (!s || s.exited) return;
      s.exited = true;
      s.endedReason = reason;
      s.status = 'exited';
      exits.forEach((l) => l({ id, code: reason === 'exit' ? 0 : null, reason }));
    },
  };
}

type GoRow = {
  id: string;
  created_by: string;
  transport: 'local' | 'cloud';
  daemon_session_id: string | null;
  computer_id: string | null;
  term_workspace_id: string | null;
  title: string;
  status: string;
  ended_reason: string | null;
  exit_code: number | null;
  ended_at: string | null;
  preset_id: null;
};
type Shell = {
  computer: string;
  screen: string;
  line: string;
  attaches: number;
  stdin: string[];
  open: Set<WebSocketRoute>;
};

export async function terminalsMock(page: Page, o: TerminalsMockOptions = {}) {
  const layouts = new Map<string, unknown>();
  const calls: string[] = [];
  const bodies: { method: string; path: string; body: unknown }[] = [];
  const rows: GoRow[] = [];
  // DELETE /projects/{id} archives (deleted_at); GET /projects leaves archived rows out, as Go does.
  const deleted = new Set<string>();
  let seq = 0;
  const newRow = (b: Record<string, unknown>): GoRow => {
    const r: GoRow = {
      created_by: 'user-e2e',
      id: `00000000-0000-4000-a000-${String(++seq).padStart(12, '0')}`,
      transport: b.transport === 'cloud' ? 'cloud' : 'local',
      daemon_session_id: typeof b.daemon_session_id === 'string' ? b.daemon_session_id : null,
      computer_id: typeof b.computer_id === 'string' ? b.computer_id : null,
      term_workspace_id: typeof b.term_workspace_id === 'string' ? b.term_workspace_id : null,
      title: typeof b.title === 'string' ? b.title : 'Terminal',
      status: 'idle',
      ended_reason: null,
      exit_code: null,
      ended_at: null,
      preset_id: null,
    };
    rows.push(r);
    return r;
  };

  // The exec stream for cloud sessions (T-37), as Go answers it over the MIOSA fake.
  const shells = new Map<string, Shell>();
  await page.routeWebSocket(/\/api\/v1\/fos\/compute\/computers\/[^/]+\/exec\/stream\?.*session=/, (ws) => {
    const url = new URL(ws.url());
    const sid = url.searchParams.get('session') ?? '';
    const computer = url.pathname.split('/')[6] ?? '';
    const row = rows.find((r) => r.id === sid && r.transport === 'cloud');
    // Go: an unknown session, or one on another computer, is not_found before the upgrade.
    if (!row || row.computer_id !== computer || row.ended_at) return void ws.close({ code: 4404, reason: 'not_found' });
    let sh = shells.get(sid);
    const reattach = !!o.tmux && !!sh;
    if (!sh || !o.tmux) {
      sh = {
        computer,
        screen: '',
        line: '',
        attaches: 0,
        stdin: [],
        open: new Set(),
      };
      shells.set(sid, sh);
    }
    const shell = sh;
    shell.attaches++;
    shell.open.add(ws);
    const send = (data: string) => ws.send(JSON.stringify({ type: 'stdout', data }));
    const out = (data: string) => {
      shell.screen += data;
      send(data);
    };
    if (!o.tmux) send(NO_TMUX);
    // tmux new -A: a reattach redraws the screen the shell kept.
    if (reattach) send(`\x1b[2J\x1b[H${shell.screen}`);
    else out('$ ');
    ws.onMessage((m) => {
      const f = JSON.parse(String(m)) as { type: string; data?: string };
      if (f.type === 'close') {
        shell.open.delete(ws);
        return void ws.close();
      }
      if (f.type !== 'stdin') return;
      shell.stdin.push(f.data ?? '');
      for (const ch of f.data ?? '') {
        if (ch === '\r' || ch === '\n') {
          out('\r\n');
          const cmd = shell.line.trim();
          shell.line = '';
          if (cmd === 'exit') {
            ws.send(JSON.stringify({ type: 'exit', code: 0 }));
            ws.send(JSON.stringify({ type: 'close' }));
            shells.delete(sid);
            return;
          }
          if (cmd.startsWith('echo ')) out(`${cmd.slice(5)}\r\n`);
          else if (cmd) out(`ran: ${cmd}\r\n`);
          out('$ ');
        } else if (ch >= ' ') {
          shell.line += ch;
          out(ch);
        }
      }
    });
    ws.onClose(() => shell.open.delete(ws));
  });
  const exec = {
    /** Drop every open stream of a session (the network went away). */
    drop(sid: string) {
      const sh = shells.get(sid);
      for (const ws of sh?.open ?? []) void ws.close({ code: 4001, reason: 'dropped' }).catch(() => undefined);
      sh?.open.clear();
      if (sh && !o.tmux) shells.delete(sid);
    },
    attaches: (sid: string) => shells.get(sid)?.attaches ?? 0,
    stdin: (sid: string) => shells.get(sid)?.stdin.join('') ?? '',
    sessions: () => [...shells.keys()],
  };

  await page.route(`${API_URL}/api/v1/fos/terminals/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    calls.push(`${req.method()} ${url.pathname}`);
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors(route) });
    const json = (b: unknown, status = 200) => route.fulfill({ status, headers: { ...cors(route), 'content-type': 'application/json' }, body: JSON.stringify(b) });
    const p = url.pathname.replace('/api/v1/fos/terminals', '');
    let body: Record<string, unknown>;
    try {
      body = (req.postDataJSON() as Record<string, unknown>) ?? {};
    } catch {
      body = {};
    }
    if (req.method() !== 'GET') bodies.push({ method: req.method(), path: p, body });
    if (p === '/projects') return json((o.projects ?? []).filter((x) => !deleted.has(String(x.id))));
    const proj = /^\/projects\/([^/]+)$/.exec(p);
    if (proj && req.method() === 'DELETE') {
      const row = (o.projects ?? []).find((x) => x.id === proj[1]);
      if (!row) return json({ error: { code: 'not_found', message: 'Not found.' } }, 404);
      if (o.otherMachine?.includes(proj[1]!)) return json({ error: { code: 'forbidden', reason: 'other_machine', message: 'This project lives on another Mac. Change it in the FounderOS app there.' } }, 403);
      deleted.add(proj[1]!);
      return json({ ...row, deleted_at: new Date().toISOString() });
    }
    if (p === '/workspaces') return json(o.workspaces ?? []);
    const lay = /^\/workspaces\/([^/]+)\/layout$/.exec(p);
    if (lay) {
      if (req.method() === 'PUT') {
        layouts.set(lay[1]!, req.postDataJSON());
        return route.fulfill({ status: 204, headers: cors(route) });
      }
      // Go answers the empty layout when none is stored.
      return json(layouts.get(lay[1]!) ?? { version: 1, tabs: [], activeTabId: null });
    }
    if (p === '/sessions' && req.method() === 'GET') return json(rows);
    if (p === '/sessions' && req.method() === 'POST') return json(newRow(body), 201);
    const one = /^\/sessions\/([^/]+)$/.exec(p);
    if (one && req.method() === 'PATCH') {
      const r = rows.find((x) => x.id === one[1]);
      if (!r) return json({ error: { code: 'not_found', message: 'Not found.' } }, 404);
      if (typeof body.status === 'string') r.status = body.status;
      if (typeof body.ended_reason === 'string') r.ended_reason = body.ended_reason;
      if (typeof body.exit_code === 'number') r.exit_code = body.exit_code;
      if (r.status === 'exited') r.ended_at ??= new Date().toISOString();
      return json(r);
    }
    // Move to cloud (T-38): Go's answers, from TestMoveToCloudNeedsPushedBranch.
    const mv = /^\/sessions\/([^/]+)\/move-to-cloud$/.exec(p);
    if (mv && req.method() === 'POST') {
      const local = rows.find((x) => x.id === mv[1] && x.transport === 'local');
      if (!local) return json({ error: { code: 'not_found', message: 'Not found.' } }, 404);
      const w = (o.workspaces ?? []).find((x) => x.id === local.term_workspace_id) as { branch?: string; project_id?: string } | undefined;
      if (!w)
        return json(
          {
            error: {
              code: 'invalid',
              message: 'Move to cloud takes a terminal in a workspace on this Mac.',
            },
          },
          400,
        );
      const remote = ((o.projects ?? []).find((x) => x.id === w.project_id) as { remote_url?: string } | undefined)?.remote_url;
      const branch = w.branch ?? '';
      if (!remote)
        return json(
          {
            error: {
              code: 'conflict',
              reason: 'no_remote',
              message: "This project has no https remote, so a cloud machine can't fetch it.",
            },
          },
          409,
        );
      const commits = Number(body.unpushed_commits ?? 0);
      if (commits > 0)
        return json(
          {
            error: {
              code: 'conflict',
              reason: 'unpushed',
              message: 'Push this branch first, then move it to the cloud.',
              detail: { commits, push: `git push -u origin ${quote(branch)}` },
            },
          },
          409,
        );
      const cloud = newRow({
        transport: 'cloud',
        computer_id: body.computer_id,
        term_workspace_id: local.term_workspace_id,
        title: `${local.title} (cloud)`,
      });
      return json({
        cloud_session: cloud,
        commands: moveCommands(remote, branch),
        branch,
        resume_preset_id: null,
      });
    }
    if (p === '/scripted') return o.scripted ? json(SCRIPTED) : json({ error: { code: 'not_found', message: 'Not found.' } }, 404);
    return json({ error: { code: 'not_found', message: 'No such terminals route' } }, 404);
  });
  if (o.bridge !== false) await page.addInitScript(installTermBridge, API_URL);
  return { calls, layouts, rows, bodies, exec, deleted };
}
