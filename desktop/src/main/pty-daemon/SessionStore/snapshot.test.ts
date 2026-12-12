// T-02: the SessionStore. A reattaching client gets the serialized screen,
// then the ring after it, then replay-complete, and its seqs join live
// output with no gap; the ring holds the last 64 KB; the handoff snapshot
// round-trips the screen, the seq and the ring.

import assert from "node:assert/strict";
import * as path from "node:path";
import test from "node:test";
import { Terminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import { DaemonClient, type OutputEvent } from "../../terminals/client";
import { FakePty, META, startFakeServer, tempRunDir } from "../testing";
import { LIMITS } from "../protocol";
import { SessionStore } from "./SessionStore";
import { readSnapshot, serializeSessions, writeSnapshot } from "./snapshot";

const tick = () => new Promise((r) => setTimeout(r, 20));

/** Render bytes into a fresh headless terminal and return its visible text. */
async function render(bytes: string, cols = 80, rows = 24): Promise<string> {
  const t = new Terminal({ cols, rows, scrollback: 1000, allowProposedApi: true });
  await new Promise<void>((r) => t.write(bytes, r));
  const lines: string[] = [];
  const b = t.buffer.active;
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
  t.dispose();
  return lines.join("\n").replace(/\s+$/, "");
}

test("reattach shows the same screen", async () => {
  const { server, socketPath, token, ptys } = await startFakeServer();
  try {
    const a = new DaemonClient({ socketPath, token });
    await a.connect();
    await a.open("s1", META);
    const seenA: OutputEvent[] = [];
    a.onOutput((e) => seenA.push(e));
    await a.subscribe("s1");
    const pty = ptys[0]!;
    // A screen with colour, a cursor move and a clear, as a shell draws it.
    pty.emit("one\r\ntwo \x1b[31mred\x1b[0m\r\n");
    pty.emit("\x1b[2J\x1b[Hfresh screen\r\n$ ");
    for (let i = 0; i < 40; i++) pty.emit(`line ${i}\r\n`);
    await tick();
    const liveText = seenA.filter((e) => !e.replay).map((e) => e.data.toString("utf8")).join("");
    a.end();

    // A second client attaches: what it draws equals what the first drew.
    const b = new DaemonClient({ socketPath, token });
    await b.connect();
    const seenB: OutputEvent[] = [];
    b.onOutput((e) => seenB.push(e));
    await b.subscribe("s1");
    const replay = seenB.map((e) => e.data.toString("utf8")).join("");
    assert.equal(seenB[0]?.replay, "screen");
    assert.equal(await render(replay), await render(liveText));
    b.end();
  } finally {
    await server.close();
  }
});

test("ring keeps the last 64 KB", () => {
  const store = new SessionStore();
  const s = store.add("r", new FakePty(META));
  let total = "";
  for (let i = 0; i < 300; i++) {
    const chunk = `${String(i).padStart(5, "0")}:${"x".repeat(1018)}\n`;
    total += chunk;
    store.appendOutput(s, Buffer.from(chunk));
  }
  const ring = store.ringBytes(s).toString("utf8");
  assert.ok(ring.length <= LIMITS.ringBytes, `ring holds ${ring.length} bytes`);
  assert.ok(ring.length > LIMITS.ringBytes - 1024 * 2, `ring holds only ${ring.length} bytes`);
  assert.ok(total.endsWith(ring), "the ring is the tail of the output");
  assert.equal(s.seq, 300);
  assert.equal(s.ring[s.ring.length - 1]!.seq, 300);
  // Seqs in the ring are contiguous.
  for (let i = 1; i < s.ring.length; i++) assert.equal(s.ring[i]!.seq, s.ring[i - 1]!.seq + 1);
  store.delete("r");
});

test("seq contiguous across subscribe", async () => {
  const { server, socketPath, token, ptys } = await startFakeServer();
  try {
    const owner = new DaemonClient({ socketPath, token });
    await owner.connect();
    await owner.open("s2", META);
    const pty = ptys[0]!;
    for (let i = 0; i < 50; i++) pty.emit(`before ${i}\r\n`);
    // Subscribe while output keeps arriving: the replay's last seq and the
    // first live seq meet exactly.
    const c = new DaemonClient({ socketPath, token });
    await c.connect();
    const seen: OutputEvent[] = [];
    c.onOutput((e) => seen.push(e));
    let n = 0;
    const flood = setInterval(() => pty.emit(`during ${n++}\r\n`), 1);
    const { seq } = await c.subscribe("s2");
    await tick();
    clearInterval(flood);
    for (let i = 0; i < 20; i++) pty.emit(`after ${i}\r\n`);
    await tick();
    const screen = seen.find((e) => e.replay === "screen")!;
    assert.ok(screen, "the screen comes first");
    assert.equal(seen[0], screen);
    const rest = seen.slice(1);
    let last = screen.seq;
    for (const e of rest) {
      assert.equal(e.seq, last + 1, `seq ${e.seq} follows ${last}`);
      last = e.seq;
    }
    const replayEnd = rest.filter((e) => e.replay === "ring").pop()?.seq ?? screen.seq;
    assert.equal(seq, replayEnd);
    assert.equal(last, (await owner.list())[0]!.seq);
    owner.end();
    c.end();
  } finally {
    await server.close();
  }
});

test("the handoff snapshot round-trips screen, seq and ring", async () => {
  const store = new SessionStore();
  const s = store.add("h", new FakePty(META));
  store.appendOutput(s, Buffer.from("hello\r\n"));
  store.appendOutput(s, Buffer.from("world"));
  const { screen } = await store.screenSnapshot(s);
  const dir = tempRunDir();
  const file = path.join(dir, "h.snap");
  writeSnapshot(file, serializeSessions({ sessions: [s], fdIndexBySessionId: new Map([["h", 4]]), screens: new Map([["h", screen]]) }));
  const back = readSnapshot(file);
  assert.equal(back.sessions.length, 1);
  const r = back.sessions[0]!;
  assert.equal(r.seq, 2);
  assert.equal(r.fdIndex, 4);
  assert.deepEqual(r.ring.map((x) => [x.seq, x.chunk.toString()]), [
    [1, "hello\r\n"],
    [2, "world"],
  ]);
  // A successor's store rebuilt from it shows the same screen.
  const store2 = new SessionStore();
  const s2 = store2.add("h", new FakePty(META), { seq: r.seq, screen: r.screen, ring: r.ring });
  const again = await store2.screenSnapshot(s2);
  assert.equal(again.seq, 2);
  const t = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  const ser = new SerializeAddon();
  t.loadAddon(ser as never);
  await new Promise<void>((res) => t.write(again.screen, res));
  assert.match(t.buffer.active.getLine(1)?.translateToString(true) ?? "", /world/);
  store.delete("h");
  store2.delete("h");
});
