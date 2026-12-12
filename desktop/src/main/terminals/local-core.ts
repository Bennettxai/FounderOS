// The daemon-backed PTY core (T-12, D46): `fos:local-pty:*` (This Mac in
// Compute, and the BusinessOS desktop window's Terminal) runs its PTYs in
// the PTY daemon through the engine. Its contract stays as 2.1 had it:
// terminal/local-pty.ts still ends a window's PTYs when the window closes,
// navigates or reloads, and on app quit (killAll).

import type { PtyCore, PtySpawnResult } from "../terminal/pty-manager";
import type { Sink, TerminalEngine } from "./engine";

export function daemonPtyCore(engine: TerminalEngine): PtyCore {
  const sinks = new Map<string, Sink>();
  return {
    available() {
      const a = engine.available();
      return a.ok ? { available: true } : { available: false, reason: a.reason };
    },
    async spawn(o): Promise<PtySpawnResult> {
      let id: string;
      try {
        // local-pty.ts ran the operator check for this window just before.
        ({ sessionId: id } = await engine.open(
          { cwd: o.cwd, cols: o.cols, rows: o.rows, shell: o.program, argv: o.args, env: o.env, origin: "local-pty", title: "This Mac" },
          async () => true,
        ));
      } catch (e) {
        return { ok: false, error: `The shell did not start: ${(e as Error).message}` };
      }
      const sink: Sink = {
        output: (data) => o.onData(data),
        exit: (code) => {
          sinks.delete(id);
          o.onExit(code ?? -1);
        },
      };
      sinks.set(id, sink);
      const { snapshot } = await engine.attach(id, sink);
      // What the shell printed before the attach, delivered once the caller
      // has the id (local-pty sends data only for ids it knows).
      if (snapshot) setImmediate(() => o.onData(snapshot));
      return { ok: true, id };
    },
    write(id, data) {
      if (!sinks.has(id)) return false;
      engine.input(id, data);
      return true;
    },
    resize(id, cols, rows) {
      if (!sinks.has(id)) return false;
      try {
        engine.resize(id, cols, rows);
      } catch {
        /* resize can race with exit */
      }
      return true;
    },
    kill(id) {
      if (!sinks.has(id)) return false;
      // The exit still reaches the caller through the sink, as node-pty's did.
      void engine.kill(id).catch(() => undefined);
      return true;
    },
    has(id) {
      return sinks.has(id);
    },
    async killAll() {
      for (const [id, sink] of sinks) engine.detach(id, sink);
      sinks.clear();
      await engine.endLocalPtys();
    },
  };
}
