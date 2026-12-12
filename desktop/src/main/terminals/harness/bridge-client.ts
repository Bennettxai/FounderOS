// The HarnessBridge's Electron end (CR68, T-54). In local operator mode
// Electron main keeps one WebSocket to Go at /api/v1/fos/local/harness/ws
// on the loopback API, with the operator's session and FOS_OPERATOR_SECRET
// (2.1 CR4). Go's terminals.Bridge sends launch, prompt and stop requests
// (each naming its workspace); main answers each through the launcher (the
// daemon does the work) and pushes state changes (started, waiting,
// exited). It reconnects with backoff while operator mode holds, and stops
// when it doesn't. A guest's request, or one carrying a guest's text, is
// refused here too (T-35), before the launcher is called.

export const BRIDGE_PATH = "/api/v1/fos/local/harness/ws";
export const BRIDGE_VERSION = 1;

export interface BridgeLaunch {
  term_workspace_id: string;
  preset_id: string;
  prompt?: string;
  initiator: { kind: string; run_id?: string; guest_text?: boolean };
}

// What the bridge needs of T's launcher (harness/launch.ts through the engine).
export interface HarnessLauncher {
  launch(workspace: string, r: BridgeLaunch): Promise<{ sessionId: string }>;
  prompt(workspace: string, sessionId: string, text: string): Promise<void>;
  stop(workspace: string, sessionId: string): Promise<void>;
  // State changes of harness sessions, for every subscriber; returns an unsubscribe.
  onState(cb: (e: { sessionId: string; state: "started" | "waiting" | "exited"; code?: number | null }) => void): () => void;
}

export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface BridgeClientDeps {
  apiUrl: string;
  secret(): string | null;
  // The session cookie header for the API's origin (Electron's cookie jar).
  cookie(): Promise<string | null>;
  // Opens a socket with request headers (Node's WebSocket accepts them; a page's can't).
  connect(url: string, headers: Record<string, string>): SocketLike;
  launcher: HarnessLauncher;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  log?: (line: string) => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GUEST_REFUSED = "A request that carries a guest's words never starts anything on this Mac.";

export function bridgeUrl(apiUrl: string): string {
  const u = new URL(BRIDGE_PATH, apiUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  return u.toString();
}

export class BridgeClient {
  private sock: SocketLike | null = null;
  private stopped = true;
  private backoff = 1000;
  private offState: (() => void) | null = null;

  constructor(private readonly d: BridgeClientDeps) {}

  get connected(): boolean {
    return this.sock !== null;
  }

  async start(): Promise<boolean> {
    const secret = this.d.secret();
    if (!secret) return false; // no operator mode: nothing to dial
    this.stopped = false;
    const cookie = await this.d.cookie();
    const headers: Record<string, string> = { "X-FOS-Operator": secret };
    if (cookie) headers.Cookie = cookie;
    const s = this.d.connect(bridgeUrl(this.d.apiUrl), headers);
    s.onopen = () => {
      this.sock = s;
      this.backoff = 1000;
      s.send(JSON.stringify({ t: "hello", v: BRIDGE_VERSION }));
      this.offState?.();
      this.offState = this.d.launcher.onState((e) => this.send({ t: "state", session_id: e.sessionId, state: e.state, code: e.code ?? undefined }));
    };
    s.onmessage = (ev) => void this.onMessage(typeof ev.data === "string" ? ev.data : String(ev.data));
    s.onerror = () => {};
    s.onclose = () => {
      if (this.sock === s) this.sock = null;
      this.offState?.();
      this.offState = null;
      if (this.stopped) return;
      const wait = this.backoff;
      this.backoff = Math.min(this.backoff * 2, 30_000);
      (this.d.setTimeout ?? setTimeout)(() => void this.start(), wait);
    };
    return true;
  }

  stop(): void {
    this.stopped = true;
    this.offState?.();
    this.offState = null;
    this.sock?.close();
    this.sock = null;
  }

  private send(m: Record<string, unknown>): void {
    try {
      this.sock?.send(JSON.stringify(m));
    } catch {
      /* the close handler reconnects */
    }
  }

  private async onMessage(text: string): Promise<void> {
    let m: { t?: unknown; id?: unknown; op?: unknown; workspace_id?: unknown; session_id?: unknown; text?: unknown; launch?: unknown };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m.t === "ping") return this.send({ t: "pong" });
    if (m.t !== "req" || typeof m.id !== "string") return;
    const id = m.id;
    const fail = (code: string, message: string) => this.send({ t: "res", id, ok: false, error: { code, message } });
    const ws = typeof m.workspace_id === "string" && UUID.test(m.workspace_id) ? m.workspace_id : null;
    if (!ws) return fail("invalid", "A request names its workspace.");
    try {
      switch (m.op) {
        case "launch": {
          const l = m.launch as BridgeLaunch | undefined;
          if (!l || typeof l.preset_id !== "string" || !UUID.test(l.preset_id) || typeof l.term_workspace_id !== "string") return fail("invalid", "A launch names a preset and a workspace.");
          if (l.initiator?.kind === "guest" || l.initiator?.guest_text === true) return fail("guest", GUEST_REFUSED);
          if (l.prompt !== undefined && (typeof l.prompt !== "string" || l.prompt.includes("\0"))) return fail("invalid", "The prompt must be text.");
          const r = await this.d.launcher.launch(ws, l);
          return this.send({ t: "res", id, ok: true, session_id: r.sessionId });
        }
        case "prompt":
          if (typeof m.session_id !== "string" || typeof m.text !== "string" || m.text.includes("\0")) return fail("invalid", "A prompt names a session and its text.");
          await this.d.launcher.prompt(ws, m.session_id, m.text);
          return this.send({ t: "res", id, ok: true });
        case "stop":
          if (typeof m.session_id !== "string") return fail("invalid", "A stop names a session.");
          await this.d.launcher.stop(ws, m.session_id);
          return this.send({ t: "res", id, ok: true });
        default:
          return fail("invalid", "Unknown request.");
      }
    } catch (e) {
      // The launcher's refusal (not operator, preset, cwd, binary): its
      // message is shown to the person; no prompt or env is in it.
      return fail("refused", e instanceof Error ? e.message.slice(0, 300) : "Refused.");
    }
  }
}
