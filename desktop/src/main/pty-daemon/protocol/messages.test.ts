// T-01: the ported protocol. Every message type round-trips through the
// framing, and a client speaking another protocol version gets an error and
// may then only ask for the update handoff.

import assert from "node:assert/strict";
import * as net from "node:net";
import test from "node:test";
import { DaemonClient } from "../../terminals/client";
import { startFakeServer } from "../testing";
import { decodeFrame, encodeFrame, FrameDecoder, MAX_FRAME_BYTES } from "./framing";
import { CLIENT_MESSAGE_TYPES, SERVER_MESSAGE_TYPES, type ClientMessage, type ServerMessage } from "./messages";
import { CURRENT_PROTOCOL_VERSION, compareVersions } from "./version";

const meta = { shell: "/bin/zsh", argv: ["-l"], cwd: "/tmp", env: { TERM: "xterm-256color" }, cols: 80, rows: 24 };
const CLIENT: ClientMessage[] = [
  { type: "hello", protocols: [3], token: "ab".repeat(32), clientVersion: "t" },
  { type: "open", id: "s1", meta },
  { type: "input", id: "s1" },
  { type: "resize", id: "s1", cols: 100, rows: 30 },
  { type: "colors", id: "s1" },
  { type: "close", id: "s1", signal: "SIGHUP" },
  { type: "list" },
  { type: "subscribe", id: "s1", replay: true },
  { type: "unsubscribe", id: "s1" },
  { type: "prepare-upgrade" },
];
const SERVER: ServerMessage[] = [
  { type: "hello-ack", protocol: 3, daemonVersion: "2.2.0", daemonPid: 1 },
  { type: "open-ok", id: "s1", pid: 42 },
  { type: "output", id: "s1", seq: 7 },
  { type: "replay-complete", id: "s1", seq: 7 },
  { type: "exit", id: "s1", code: 0, signal: null },
  { type: "closed", id: "s1" },
  { type: "list-reply", sessions: [{ id: "s1", pid: 42, cols: 80, rows: 24, alive: true, seq: 7 }] },
  { type: "error", id: "s1", message: "nope", code: "ENOENT" },
  { type: "upgrade-prepared", result: { ok: true, successorPid: 43 } },
];

test("every message round-trips through framing", () => {
  assert.deepEqual(CLIENT.map((m) => m.type).sort(), [...CLIENT_MESSAGE_TYPES].sort());
  assert.deepEqual(SERVER.map((m) => m.type).sort(), [...SERVER_MESSAGE_TYPES].sort());
  for (const m of [...CLIENT, ...SERVER]) {
    const payload = m.type === "input" || m.type === "output" ? Buffer.from([0, 1, 2, 0xff, 0x1b, 0x5b]) : undefined;
    const back = decodeFrame(encodeFrame(m, payload));
    assert.deepEqual(back.message, m);
    assert.deepEqual(back.payload ? Buffer.from(back.payload) : null, payload ?? null);
  }
  // Streamed byte by byte, the decoder yields the same frames in order.
  const all = Buffer.concat([...CLIENT, ...SERVER].map((m) => encodeFrame(m)));
  const d = new FrameDecoder();
  const got: unknown[] = [];
  for (const b of all) {
    d.push(Buffer.from([b]));
    got.push(...d.drain().map((f) => f.message));
  }
  assert.deepEqual(got, [...CLIENT, ...SERVER]);
});

test("an oversized or malformed frame throws without quoting its bytes", () => {
  const big = Buffer.alloc(8);
  big.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
  const d = new FrameDecoder();
  d.push(big);
  assert.throws(() => d.drain(), /too large/);
  const bad = Buffer.alloc(4 + 4 + 12);
  bad.writeUInt32BE(16, 0);
  bad.writeUInt32BE(12, 4);
  bad.write("{secret-text", 8);
  const d2 = new FrameDecoder();
  d2.push(bad);
  assert.throws(() => d2.drain(), (e: Error) => /malformed/.test(e.message) && !e.message.includes("secret"));
});

test("version mismatch answers error", async () => {
  const { server, socketPath, token } = await startFakeServer();
  try {
    const old = new DaemonClient({ socketPath, token, protocols: [CURRENT_PROTOCOL_VERSION - 1] });
    const r = await old.connect();
    assert.equal(r.ok, false);
    assert.equal(r.ok ? "" : r.code, "EVERSION");
    // Only the update path is open on that connection.
    await assert.rejects(old.open("x", meta), /only prepare-upgrade/);
    old.end();
    const cur = new DaemonClient({ socketPath, token });
    const ok = await cur.connect();
    assert.equal(ok.ok, true);
    cur.end();
  } finally {
    await server.close();
  }
});

test("a frame before hello, or a hello without the token, gets no reply", async () => {
  const { server, socketPath } = await startFakeServer();
  try {
    for (const first of [{ type: "list" }, { type: "hello", protocols: [3] }, { type: "hello", protocols: [3], token: "00".repeat(32) }]) {
      const got = await new Promise<{ bytes: number; closed: boolean }>((resolve) => {
        const s = net.createConnection(socketPath);
        let bytes = 0;
        s.on("data", (b) => (bytes += b.length));
        s.on("close", () => resolve({ bytes, closed: true }));
        s.on("connect", () => s.write(encodeFrame(first)));
        setTimeout(() => resolve({ bytes, closed: false }), 1500).unref();
      });
      assert.deepEqual(got, { bytes: 0, closed: true }, JSON.stringify(first));
    }
  } finally {
    await server.close();
  }
});

test("compareVersions orders dotted versions", () => {
  assert.ok(compareVersions("2.2.0", "2.2.1") < 0);
  assert.ok(compareVersions("2.10.0", "2.9.9") > 0);
  assert.equal(compareVersions("2.2", "2.2.0"), 0);
});
