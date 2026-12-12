import assert from "node:assert/strict";
import test from "node:test";
import { createInputWatchdog, type WatchdogDeps } from "./input-watchdog";

// W02-24: input that stops reaching the page is detected end to end and
// recovered once, keeping the page; a healthy page is never touched.

function harness(opts: { delivers?: () => boolean; answers?: () => boolean; ready?: () => boolean } = {}) {
  let count = 0;
  let clock = 0;
  const recovered: string[] = [];
  const logs: string[] = [];
  const deps: WatchdogDeps = {
    ask: async () => ((opts.answers ?? (() => true))() ? count : null),
    nudge: () => {
      if ((opts.delivers ?? (() => true))()) count++;
    },
    recover: (reason) => void recovered.push(reason),
    ready: opts.ready ?? (() => true),
    wait: async (ms) => void (clock += ms),
    now: () => clock,
    log: (m) => void logs.push(m),
  };
  return { deps, recovered, logs, tick: (ms: number) => (clock += ms) };
}

test("a page that receives input is healthy and never reloaded", async () => {
  const h = harness();
  const dog = createInputWatchdog(h.deps);
  assert.equal(await dog.check("a window move"), "healthy");
  assert.deepEqual(h.recovered, []);
  assert.equal(dog.stats().probes, 1);
});

test("input that never arrives is retried, then recovered once with the reason", async () => {
  const h = harness({ delivers: () => false });
  const dog = createInputWatchdog(h.deps);
  assert.equal(await dog.check("a window move"), "recovered");
  assert.deepEqual(h.recovered, ["a window move"]);
  assert.equal(dog.stats().probes, 2, "two failed probes before recovering");
  assert.match(h.logs.join("\n"), /input isn't reaching the page after a window move/);
});

test("a page that doesn't answer at all (hung) is recovered too", async () => {
  const h = harness({ answers: () => false });
  assert.equal(await createInputWatchdog(h.deps).check("the page stopped responding", true), "recovered");
});

test("one bad probe followed by a good one is not a failure", async () => {
  let first = true;
  const h = harness({
    delivers: () => {
      const ok = !first;
      first = false;
      return ok;
    },
  });
  assert.equal(await createInputWatchdog(h.deps).check("focus"), "healthy");
  assert.deepEqual(h.recovered, []);
});

test("at most one recovery a minute, so an unfixable page never loops", async () => {
  const h = harness({ delivers: () => false });
  const dog = createInputWatchdog(h.deps);
  assert.equal(await dog.check("a click", true), "recovered");
  h.tick(10_000);
  assert.equal(await dog.check("a click", true), "failing");
  assert.equal(h.recovered.length, 1);
  h.tick(60_000);
  assert.equal(await dog.check("a click", true), "recovered");
  assert.equal(h.recovered.length, 2);
});

test("checks are throttled; a page that never finishes loading is skipped, forced or not", async () => {
  const h = harness();
  const dog = createInputWatchdog(h.deps);
  assert.equal(await dog.check("a click"), "healthy");
  assert.equal(await dog.check("a click"), "skipped");
  h.tick(3_000);
  assert.equal(await dog.check("a click"), "healthy");
  let ready = false;
  const loading = createInputWatchdog(harness({ ready: () => ready }).deps);
  assert.equal(await loading.check("focus", true), "skipped");
  ready = true;
  assert.equal(await loading.check("focus", true), "healthy");
});

// The W02-24 flake: a forced check (the e2e spec's, or `unresponsive`) arrived
// while a check started by the window's own focus or load was still running,
// and answered "skipped". These race the two on purpose: the first check is
// held inside its probe until the forced one has been asked.

function gated(opts: { delivers?: () => boolean; ready?: () => boolean } = {}) {
  let count = 0;
  let clock = 0;
  let release: (() => void) | null = null;
  let held = false;
  const recovered: string[] = [];
  const deps: WatchdogDeps = {
    // The first answer waits for the test to let it through.
    ask: () =>
      held
        ? Promise.resolve(count)
        : new Promise<number>((resolve) => {
            held = true;
            release = () => resolve(count);
          }),
    nudge: () => {
      if ((opts.delivers ?? (() => true))()) count++;
    },
    recover: (reason) => void recovered.push(reason),
    ready: opts.ready ?? (() => true),
    wait: async (ms) => void (clock += ms),
    now: () => clock,
    log: () => undefined,
  };
  return {
    deps,
    recovered,
    started: () => held,
    release: () => {
      assert.ok(release, "the first check is inside its probe");
      release!();
    },
  };
}

test("a forced check asked while a focus check runs answers with that check's result, never skipped", async () => {
  const h = gated();
  const dog = createInputWatchdog(h.deps);
  const focus = dog.check("focus");
  assert.ok(h.started(), "the focus check is running");
  const forced = dog.check("test", true);
  h.release();
  assert.deepEqual(await Promise.all([focus, forced]), ["healthy", "healthy"]);
  assert.equal(dog.stats().probes, 1, "the forced check joined the running one instead of probing over it");
});

test("a forced check that joins a failing check reports its recovery, and the page is recovered once", async () => {
  const h = gated({ delivers: () => false });
  const dog = createInputWatchdog(h.deps);
  const load = dog.check("a window move");
  const forced = dog.check("test", true);
  h.release();
  assert.deepEqual(await Promise.all([load, forced]), ["recovered", "recovered"]);
  assert.deepEqual(h.recovered, ["a window move"]);
  assert.equal(dog.stats().recoveries, 1);
});

test("when the running check ends without an answer, the forced check runs its own once the page is ready", async () => {
  // The page reloads under the focus check: its first probe fails and the
  // page reads as not ready right after, so the focus check ends "skipped".
  // By the time the forced check looks, the page is ready again.
  const readiness = [true, false];
  let first = true;
  const h = gated({
    delivers: () => {
      const ok = !first;
      first = false;
      return ok;
    },
    ready: () => readiness.shift() ?? true,
  });
  const dog = createInputWatchdog(h.deps);
  const focus = dog.check("focus");
  const forced = dog.check("test", true);
  h.release();
  assert.equal(await focus, "skipped");
  assert.equal(await forced, "healthy");
  assert.equal(dog.stats().probes, 2, "one probe each");
});

test("an unforced check asked during a running one takes its answer too, and the throttle still holds after", async () => {
  const h = gated();
  const dog = createInputWatchdog(h.deps);
  const first = dog.check("focus");
  const click = dog.check("a click");
  h.release();
  assert.deepEqual(await Promise.all([first, click]), ["healthy", "healthy"]);
  assert.equal(await dog.check("a click"), "skipped", "throttled: the last check was just now");
  assert.equal(await dog.check("test", true), "healthy", "forced skips the throttle");
});

test("a forced check asked while the window's own load runs waits for the load, then checks", async () => {
  // The e2e flake as the Electron log showed it: the page was still loading
  // (an aborted navigation, then the app's own load) when the spec forced a
  // check, and the check answered "skipped".
  let loadingFor = 2_500;
  const h = harness({ ready: () => loadingFor <= 0 });
  const wait = h.deps.wait;
  h.deps.wait = async (ms) => {
    loadingFor -= ms;
    await wait(ms);
  };
  const dog = createInputWatchdog(h.deps);
  assert.equal(await dog.check("focus"), "skipped", "an unforced check while loading is skipped, as before");
  assert.equal(await dog.check("test", true), "healthy");
  assert.equal(dog.stats().probes, 1);
});
