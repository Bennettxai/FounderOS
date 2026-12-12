// The input watchdog (W02-24).
//
// On 2026-11-23 Brody's dev window stopped taking clicks after he tried to
// drag it: the log showed "macOS: Window move completed without beginning",
// then "Message rejected by interface blink.mojom.WidgetInputHandler", and it
// never recovered without a relaunch. A rejected message closes the pipe that
// carries input to the page, so the page keeps running and painting but no
// click, key or move reaches it again. Chromium's hang monitor doesn't see
// that (the page isn't hung), so `unresponsive` alone can't catch it.
//
// The watchdog checks the pipe end to end: it asks the page (over IPC, which
// is a different channel) how many input events it has seen, sends one
// synthetic no-op pointer move through the same input path real clicks use,
// and asks again. No change, twice, means input isn't reaching the page: it
// replaces the renderer process and reloads the same URL, so the route
// survives. It checks when a window move ends, when the window takes focus,
// on a click (at most every few seconds), and when Chromium reports the page
// unresponsive. At most one recovery a minute, so a page that can't be fixed
// by a reload never loops.
//
// One check runs at a time. A check asked for while another is running joins
// it and answers with its result, since both ask whether input reaches the
// page now. A forced check never answers "skipped" while a check is due: if
// the page is loading (the window's own load, or one that started under a
// running check), it waits for the load to finish, up to readyWaitMs, and
// then checks. Only a page that never finishes loading in that time is
// skipped, because there is no page to check.
//
// Pure logic here (input-watchdog.test.ts); window.ts wires it to Electron.

export interface WatchdogDeps {
  // The page's input counter, or null when it doesn't answer in time.
  ask(): Promise<number | null>;
  // Send one synthetic, harmless input event through the page's input path.
  nudge(): void;
  // Replace the renderer and reload the same URL.
  recover(reason: string): void;
  // False while the page is loading or gone: nothing to check yet.
  ready(): boolean;
  wait(ms: number): Promise<void>;
  now(): number;
  log(message: string): void;
}

export interface WatchdogOptions {
  settleMs: number;
  retryMs: number;
  throttleMs: number;
  cooldownMs: number;
  failuresToRecover: number;
  // How long a forced check waits for a loading page, and how often it looks.
  readyWaitMs: number;
  readyPollMs: number;
}

export const WATCHDOG_DEFAULTS: WatchdogOptions = {
  settleMs: 300,
  retryMs: 1000,
  throttleMs: 3000,
  cooldownMs: 60_000,
  failuresToRecover: 2,
  readyWaitMs: 10_000,
  readyPollMs: 100,
};

export type CheckResult = "healthy" | "recovered" | "failing" | "skipped";

export interface WatchdogStats {
  probes: number;
  recoveries: number;
  last: CheckResult | null;
}

export function createInputWatchdog(deps: WatchdogDeps, options: Partial<WatchdogOptions> = {}) {
  const opts = { ...WATCHDOG_DEFAULTS, ...options };
  let inFlight: Promise<CheckResult> | null = null;
  let lastCheckAt = -Infinity;
  let lastRecoveryAt = -Infinity;
  const stats: WatchdogStats = { probes: 0, recoveries: 0, last: null };

  async function probe(): Promise<boolean> {
    stats.probes++;
    const before = await deps.ask();
    if (before === null) return false;
    deps.nudge();
    await deps.wait(opts.settleMs);
    const after = await deps.ask();
    return after !== null && after > before;
  }

  async function run(reason: string): Promise<CheckResult> {
    const done = (r: CheckResult) => {
      stats.last = r;
      return r;
    };
    for (let attempt = 1; attempt <= opts.failuresToRecover; attempt++) {
      if (await probe()) return done("healthy");
      if (!deps.ready()) return done("skipped");
      if (attempt < opts.failuresToRecover) await deps.wait(opts.retryMs);
    }
    if (deps.now() - lastRecoveryAt < opts.cooldownMs) {
      deps.log(`[watchdog] input still isn't reaching the page after ${reason}; already recovered in the last minute, so not again`);
      return done("failing");
    }
    lastRecoveryAt = deps.now();
    stats.recoveries++;
    deps.log(`[watchdog] input isn't reaching the page after ${reason}; reloading it in a new renderer`);
    deps.recover(reason);
    return done("recovered");
  }

  // A loading page, for a forced check: wait for it to be ready, up to readyWaitMs.
  async function readyForForced(): Promise<boolean> {
    const until = deps.now() + opts.readyWaitMs;
    while (!deps.ready()) {
      if (deps.now() >= until) return false;
      await deps.wait(opts.readyPollMs);
    }
    return true;
  }

  // `force` skips the throttle (tests, and `unresponsive`, which is rare).
  async function check(reason: string, force = false): Promise<CheckResult> {
    for (;;) {
      // A check is running (a focus, a load, a click): this one is the same
      // question asked at the same time, so it takes that check's answer.
      while (inFlight) {
        const r = await inFlight;
        if (!force || r !== "skipped") return r;
        // The running check ended without an answer; a forced check is still due.
      }
      if (!deps.ready() && !(force && (await readyForForced()))) return "skipped";
      // Another check may have started while this one waited for the load.
      if (!inFlight) break;
    }
    if (!force && deps.now() - lastCheckAt < opts.throttleMs) return "skipped";
    lastCheckAt = deps.now();
    const current = run(reason).finally(() => {
      if (inFlight === current) inFlight = null;
    });
    inFlight = current;
    return current;
  }

  return { check, stats: () => ({ ...stats }) };
}
