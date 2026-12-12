// T-09: the daemon's limits (64 live sessions, 64 KB per input, cols 2 to
// 500 and rows 1 to 300, clamped) and its log, which holds message types,
// session ids and codes only, never a byte typed or printed.

import assert from "node:assert/strict";
import test from "node:test";
import { DaemonClient } from "../terminals/client";
import { LIMITS } from "./protocol";
import { META, startFakeServer } from "./testing";

const tick = () => new Promise((r) => setTimeout(r, 20));

test("65th open refused", async () => {
  const { server, socketPath, token } = await startFakeServer();
  try {
    const c = new DaemonClient({ socketPath, token });
    await c.connect();
    for (let i = 0; i < LIMITS.sessions; i++) await c.open(`s${i}`, META);
    await assert.rejects(c.open("s64", META), (e: Error & { code?: string }) => e.code === "ELIMIT");
    // Closing one frees a slot.
    await c.close("s0");
    await tick();
    await c.open("s64", META);
    c.end();
  } finally {
    await server.close();
  }
});

test("input over 64 KB refused", async () => {
  const { server, socketPath, token, ptys } = await startFakeServer();
  try {
    const c = new DaemonClient({ socketPath, token });
    await c.connect();
    await c.open("i", META);
    c.input("i", Buffer.alloc(LIMITS.inputBytes, 0x61));
    c.input("i", Buffer.alloc(LIMITS.inputBytes + 1, 0x62));
    await tick();
    const written = Buffer.concat(ptys[0]!.written);
    assert.equal(written.length, LIMITS.inputBytes, "only the 64 KB write reached the PTY");
    assert.ok(!written.includes(0x62));
    c.end();
  } finally {
    await server.close();
  }
});

test("cols and rows are clamped", async () => {
  const { server, socketPath, token, ptys } = await startFakeServer();
  try {
    const c = new DaemonClient({ socketPath, token });
    await c.connect();
    await c.open("c", { ...META, cols: 10_000, rows: 0 });
    assert.equal(ptys[0]!.meta.cols, 500);
    assert.equal(ptys[0]!.meta.rows, 1);
    c.resize("c", 1, 99_999);
    await tick();
    assert.equal(ptys[0]!.meta.cols, 2);
    assert.equal(ptys[0]!.meta.rows, 300);
    c.end();
  } finally {
    await server.close();
  }
});

test("log holds no output or input bytes", async () => {
  const { server, socketPath, token, ptys, logs } = await startFakeServer();
  const MARK_IN = "fos-in-marker-7c1e";
  const MARK_OUT = "fos-out-marker-93ab";
  try {
    const c = new DaemonClient({ socketPath, token });
    await c.connect();
    await c.open("l", { ...META, env: { SECRETISH: "fos-env-marker-55d0" } });
    await c.subscribe("l");
    c.input("l", `echo ${MARK_IN}\r`);
    c.input("l", Buffer.alloc(LIMITS.inputBytes + 10, 0x41)); // an error path, too
    ptys[0]!.emit(`${MARK_OUT}\r\n`);
    await tick();
    await c.close("l");
    await tick();
    c.end();
  } finally {
    await server.close();
  }
  const text = JSON.stringify(logs);
  assert.ok(logs.length > 3, "the log records events");
  for (const m of [MARK_IN, MARK_OUT, "fos-env-marker-55d0", "AAAA"]) assert.ok(!text.includes(m), `log contains ${m}`);
  for (const e of logs) for (const k of Object.keys(e)) assert.ok(["t", "id", "code", "n"].includes(k), `log field ${k}`);
});
