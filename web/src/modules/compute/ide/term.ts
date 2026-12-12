/**
 * The IDE terminal's session logic (W13 §4.3), apart from its view (the kit's
 * TerminalSession, xterm.js, in terminal.tsx): one shell, either M06's exec
 * stream (a WebSocket with stdin, resize and close frames) or This Mac's PTY
 * over window.fos.local.pty. The bytes pass through untouched; the terminal
 * draws them.
 *
 * Input bytes are never logged here (R04 §0 #2).
 */

/** Scrollback kept per terminal. */
export const SCROLLBACK = 5000;

// ---- sessions ----

export type TermStatus = 'connecting' | 'connected' | 'closed' | 'error';

export interface TermSession {
  send(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

export type SessionEvents = {
  output: (data: string, kind: 'stdout' | 'stderr') => void;
  status: (s: TermStatus, why?: string) => void;
  exit: (code: number) => void;
};

type ExecFrame = { type: string; data?: string; code?: number | null };

type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
};

/**
 * M06's exec stream (§5.2): client frames stdin, resize and close; server
 * frames stdout, stderr, exit, error and close. The relay checks the
 * workspace, the role and the origin before it upgrades.
 */
export function execSession(url: string, ev: SessionEvents, size: { cols: number; rows: number }, make: (u: string) => SocketLike = (u) => new WebSocket(u) as unknown as SocketLike): TermSession {
  const ws = make(url);
  let last = size;
  const frame = (f: Record<string, unknown>) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(f));
  };
  ws.onopen = () => {
    ev.status('connected');
    frame({ type: 'resize', cols: last.cols, rows: last.rows });
  };
  ws.onmessage = (m) => {
    let f: ExecFrame;
    try {
      f = JSON.parse(String(m.data)) as ExecFrame;
    } catch {
      return;
    }
    if (f.type === 'stdout' || f.type === 'stderr') ev.output(f.data ?? '', f.type);
    else if (f.type === 'error') ev.output(`${f.data ?? 'The shell reported an error.'}\r\n`, 'stderr');
    else if (f.type === 'exit') ev.exit(f.code ?? 0);
    else if (f.type === 'close') ev.status('closed');
  };
  let failed = false;
  ws.onerror = () => {
    failed = true;
    ev.status('error', 'The connection to the shell dropped.');
  };
  ws.onclose = () => {
    if (!failed) ev.status('closed');
  };
  return {
    send: (data) => frame({ type: 'stdin', data }),
    resize: (cols, rows) => {
      last = { cols, rows };
      frame({ type: 'resize', cols, rows });
    },
    close: () => {
      ws.onclose = null;
      ws.onerror = null;
      frame({ type: 'close' });
      ws.close();
    },
  };
}

export type LocalPtyLike = {
  create(o: { cols: number; rows: number; cwd?: string }): Promise<{ id: string }>;
  input(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  kill(id: string): Promise<void>;
  onData(cb: (e: { id: string; data: string }) => void): () => void;
  onExit(cb: (e: { id: string; exitCode: number }) => void): () => void;
};

/**
 * This Mac's shell (window.fos.local.pty). Electron main checks the sender
 * and local operator mode on every create; a refusal arrives as its reason.
 */
export function localSession(pty: LocalPtyLike, ev: SessionEvents, size: { cols: number; rows: number }): TermSession {
  let id: string | null = null;
  let closed = false;
  let queued = '';
  const offData = pty.onData((e) => e.id === id && ev.output(e.data, 'stdout'));
  const offExit = pty.onExit((e) => {
    if (e.id !== id) return;
    ev.exit(e.exitCode);
    ev.status('closed');
  });
  const swallow = (p: Promise<void>) => void p.catch(() => undefined);
  pty
    .create({ cols: size.cols, rows: size.rows })
    .then((r) => {
      if (closed) {
        swallow(pty.kill(r.id));
        return;
      }
      id = r.id;
      ev.status('connected');
      if (queued) swallow(pty.input(r.id, queued));
      queued = '';
    })
    .catch((e: unknown) => ev.status('error', e instanceof Error ? e.message : "This Mac's terminal did not open."));
  return {
    send: (data) => {
      if (id) swallow(pty.input(id, data));
      else queued += data;
    },
    resize: (cols, rows) => {
      if (id) swallow(pty.resize(id, cols, rows));
    },
    close: () => {
      closed = true;
      offData();
      offExit();
      if (id) swallow(pty.kill(id));
    },
  };
}

/** At most this many terminals per person on one target (§4.3). */
export const MAX_TABS = 5;

// ---- the PTY daemon (T-14, 2.2) ----

/** window.fos.term's session calls (Terminals on the PTY daemon, T §6.2). */
export type DaemonTermLike = {
  open(o: { workspaceId?: string; cwd?: string; cols: number; rows: number }): Promise<{ sessionId: string }>;
  attach(sessionId: string): Promise<{ snapshot: string; seq: number }>;
  detach(sessionId: string): Promise<void>;
  input(sessionId: string, data: string): Promise<void>;
  resize(sessionId: string, cols: number, rows: number): Promise<void>;
  kill(sessionId: string): Promise<void>;
  onOutput(cb: (e: { id: string; seq: number; data: string }) => void): () => void;
  onExit(cb: (e: { id: string; code: number | null; reason: 'exit' | 'daemon_stopped' | 'killed' }) => void): () => void;
};

export type DaemonEvents = SessionEvents & {
  /** The session ended because the terminal service stopped (crash, reboot): not the program. */
  ended?: (reason: 'exit' | 'daemon_stopped' | 'killed', code: number | null) => void;
  /** A new session opened, with its id. */
  opened?: (sessionId: string) => void;
};

export type DaemonSession = TermSession & {
  /** Stop showing this session; it keeps running in the daemon. */
  detach(): void;
  readonly sessionId: string | null;
};

/**
 * A session in the PTY daemon (T §3.3): opens one, or attaches to
 * `sessionId`. The screen it gets on attach (the serialized screen plus
 * what printed after it) is written first; then live output, only with a
 * seq after the attach's. `detach()` unsubscribes and leaves the session
 * running; `close()` ends it.
 */
export function daemonSession(term: DaemonTermLike, ev: DaemonEvents, size: { cols: number; rows: number }, sessionId?: string): DaemonSession {
  let id: string | null = sessionId ?? null;
  let attachedSeq: number | null = null;
  let gone = false;
  let queued = '';
  // Output that arrives before the attach answers waits here, then only
  // what is newer than the snapshot is written.
  const early: { seq: number; data: string }[] = [];
  const offOut = term.onOutput((e) => {
    if (!id || e.id !== id || gone) return;
    if (attachedSeq === null) early.push({ seq: e.seq, data: e.data });
    else if (e.seq > attachedSeq) {
      attachedSeq = e.seq;
      ev.output(e.data, 'stdout');
    }
  });
  const offExit = term.onExit((e) => {
    if (!id || e.id !== id || gone) return;
    ev.exit(e.code ?? 0);
    ev.ended?.(e.reason, e.code);
    ev.status('closed');
  });
  const swallow = (p: Promise<unknown>) => void p.catch(() => undefined);
  const attach = async (sid: string) => {
    const { snapshot, seq } = await term.attach(sid);
    if (gone) {
      swallow(term.detach(sid));
      return;
    }
    if (snapshot) ev.output(snapshot, 'stdout');
    attachedSeq = seq;
    for (const e of early.splice(0)) {
      if (e.seq > (attachedSeq ?? 0)) {
        attachedSeq = e.seq;
        ev.output(e.data, 'stdout');
      }
    }
    ev.status('connected');
    swallow(term.resize(sid, size.cols, size.rows));
    if (queued) swallow(term.input(sid, queued));
    queued = '';
  };
  (id
    ? Promise.resolve(id)
    : term.open({ cols: size.cols, rows: size.rows }).then((r) => {
        id = r.sessionId;
        if (!gone) ev.opened?.(r.sessionId);
        return r.sessionId;
      })
  )
    .then((sid) => attach(sid))
    .catch((e: unknown) => ev.status('error', e instanceof Error ? e.message : "The terminal didn't open."));
  const stop = () => {
    gone = true;
    offOut();
    offExit();
  };
  return {
    get sessionId() {
      return id;
    },
    send: (data) => {
      if (id && attachedSeq !== null) swallow(term.input(id, data));
      else queued += data;
    },
    resize: (cols, rows) => {
      size = { cols, rows };
      if (id && attachedSeq !== null) swallow(term.resize(id, cols, rows));
    },
    detach: () => {
      stop();
      if (id) swallow(term.detach(id));
    },
    close: () => {
      stop();
      if (id) swallow(term.kill(id));
    },
  };
}
