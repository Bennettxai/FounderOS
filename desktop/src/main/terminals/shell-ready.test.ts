// T-11: shell-ready detection on a fake clock.

import assert from "node:assert/strict";
import test from "node:test";
import { CAP_MS, QUIET_MS, ShellReady, resetShellReadyEvidenceForTesting, shellReadyEvidence, typeWhenReady, type Clock } from "./shell-ready";

function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: Clock = {
    setTimeout: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (t) => void timers.delete(t as number),
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = due[1].at;
      timers.delete(due[0]);
      due[1].fn();
      await Promise.resolve();
    }
    now = end;
    await Promise.resolve();
  };
  return { clock, advance };
}

test("OSC 133 marks ready", async () => {
  resetShellReadyEvidenceForTesting();
  const { clock } = fakeClock();
  const r = new ShellReady({ clock, shellName: "zsh" });
  r.feed("Last login: today\r\n");
  r.feed("\x1b]13");
  r.feed("3;A\x07% ");
  assert.equal(await r.ready, "osc133");
  assert.equal(shellReadyEvidence("zsh"), "delivered");
});

test("300 ms quiet after first output", async () => {
  const { clock, advance } = fakeClock();
  const r = new ShellReady({ clock });
  let got: string | null = null;
  void r.ready.then((x) => (got = x));
  await advance(1000);
  assert.equal(got, null, "no output yet, so quiet doesn't count");
  r.feed("$ ");
  await advance(QUIET_MS - 1);
  assert.equal(got, null);
  r.feed("more");
  await advance(QUIET_MS - 1);
  assert.equal(got, null, "output resets the quiet window");
  await advance(1);
  assert.equal(got, "quiet");
});

test("5 s cap", async () => {
  const { clock, advance } = fakeClock();
  const r = new ShellReady({ clock });
  let got: string | null = null;
  void r.ready.then((x) => (got = x));
  // A chatty shell that never goes quiet for 300 ms.
  for (let t = 0; t < CAP_MS - 100; t += 100) {
    r.feed(".");
    await advance(100);
  }
  assert.equal(got, null);
  await advance(200);
  assert.equal(got, "cap");
});

test("nothing typed before ready", async () => {
  const { clock, advance } = fakeClock();
  const r = new ShellReady({ clock });
  const typed: string[] = [];
  let slow = false;
  const done = typeWhenReady(r, (d) => typed.push(d), "claude\r", () => (slow = true));
  r.feed("loading profile...");
  await advance(QUIET_MS - 50);
  assert.deepEqual(typed, []);
  await advance(100);
  assert.equal(await done, "quiet");
  assert.deepEqual(typed, ["claude\r"]);
  assert.equal(slow, false);
  // With the cap, the pane is told the shell is slow.
  const { clock: c2, advance: a2 } = fakeClock();
  const r2 = new ShellReady({ clock: c2 });
  const typed2: string[] = [];
  const done2 = typeWhenReady(r2, (d) => typed2.push(d), "x", () => (slow = true));
  await a2(CAP_MS);
  assert.equal(await done2, "cap");
  assert.equal(slow, true);
  assert.deepEqual(typed2, ["x"]);
});
