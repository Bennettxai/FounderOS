// T-28: the port scanner, ported. Real listeners for the "in the tree" and
// "outside the tree" cases; parsers on fixtures.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import test from "node:test";
import { buildProcessTrees, parseLsof, parsePortsJson, parseProcessTable, PortPoller, scanSessions, SCAN_HIDDEN_MS, SCAN_VISIBLE_MS, type DetectedPort } from "./scanner";

async function listenerChild(): Promise<{ child: ChildProcess; port: number }> {
  // A shell-like parent with a node child that listens on an ephemeral port.
  const child = spawn("/bin/sh", ["-c", `${JSON.stringify(process.execPath)} -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port)})"`], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const port = await new Promise<number>((resolve) => child.stdout!.once("data", (b) => resolve(Number(String(b).trim()))));
  return { child, port };
}

test("finds a listener in the tree", async () => {
  const { child, port } = await listenerChild();
  try {
    const ports = await scanSessions([{ sessionId: "s1", pid: child.pid!, workspaceId: "w1" }]);
    const p = ports.find((x) => x.port === port);
    assert.ok(p, `port ${port} found`);
    assert.equal(p.sessionId, "s1");
    assert.equal(p.workspaceId, "w1");
    assert.equal(p.address, "127.0.0.1");
  } finally {
    child.kill("SIGKILL");
  }
});

test("ignores listeners outside the tree", async () => {
  // This test process listens; no session's tree holds it.
  const srv = net.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const mine = (srv.address() as net.AddressInfo).port;
  const { child, port } = await listenerChild();
  try {
    const ports = await scanSessions([{ sessionId: "s1", pid: child.pid!, workspaceId: null }]);
    assert.ok(ports.some((p) => p.port === port));
    assert.ok(!ports.some((p) => p.port === mine), "a listener outside the session's tree is never shown");
    // And a stray lsof line for another pid is dropped by the parser.
    const fake = ["COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME", `node 4242 me 23u IPv4 0x1 0t0 TCP 127.0.0.1:${mine} (LISTEN)`].join("\n");
    assert.deepEqual(parseLsof(fake, new Set([1])), []);
  } finally {
    child.kill("SIGKILL");
    srv.close();
  }
});

test("labels from config", async () => {
  const labels = parsePortsJson(JSON.stringify({ ports: [{ port: 5173, label: "Web" }, { port: "x", label: 1 }, { port: 3000, label: "API" }] }));
  assert.deepEqual(labels, [
    { port: 5173, label: "Web" },
    { port: 3000, label: "API" },
  ]);
  const ports = await scanSessions([{ sessionId: "s", pid: 10, workspaceId: "w", labels: [...labels, { port: 9229, label: "Debugger", preview: false }] }], {
    table: async () => parseProcessTable("10 1\n11 10\n12 11\n"),
    lsof: async () => [
      { port: 5173, pid: 12, address: "::1", processName: "node" },
      { port: 5173, pid: 12, address: "127.0.0.1", processName: "node" },
      { port: 9229, pid: 11, address: "127.0.0.1", processName: "node" },
      { port: 7777, pid: 11, address: "0.0.0.0", processName: "python" },
    ],
  });
  assert.deepEqual(ports.map((p) => [p.port, p.label, p.address, p.preview]), [
    [5173, "Web", "127.0.0.1", true],
    [7777, null, "0.0.0.0", true],
    [9229, "Debugger", "127.0.0.1", false],
  ]);
  assert.deepEqual(buildProcessTrees(parseProcessTable("1 0\n2 1\n3 2\n9 8\n"), [2]).get(2)?.sort(), [2, 3]);
});

test("polls every 2.5 s while visible and 10 s otherwise", () => {
  const p = new PortPoller(() => [], () => {});
  assert.equal(p.intervalMs, SCAN_HIDDEN_MS);
  p.setVisible(true);
  assert.equal(p.intervalMs, SCAN_VISIBLE_MS);
  assert.equal(SCAN_VISIBLE_MS, 2500);
  assert.equal(SCAN_HIDDEN_MS, 10_000);
});

test("stopping an in-flight poll prevents updates and further scans", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let scans = 0;
  let changes = 0;
  let finish!: (ports: DetectedPort[]) => void;
  const pending = new Promise<DetectedPort[]>((resolve) => { finish = resolve; });
  const p = new PortPoller(() => [], () => { changes++; }, () => { scans++; return pending; });
  try {
    p.start();
    t.mock.timers.tick(0);
    assert.equal(scans, 1);
    p.stop();
    finish([]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.tick(SCAN_HIDDEN_MS);
    assert.equal(scans, 1, "the completed scan must not restart polling");
    assert.equal(changes, 0, "a stopped poller must not publish its in-flight result");
  } finally {
    p.stop();
  }
});

test("restarting during an in-flight poll keeps the new polling schedule", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let scans = 0;
  let changes = 0;
  let finish!: (ports: DetectedPort[]) => void;
  const pending = new Promise<DetectedPort[]>((resolve) => { finish = resolve; });
  const p = new PortPoller(() => [], () => { changes++; }, () => ++scans === 1 ? pending : Promise.resolve([]));
  try {
    p.start();
    t.mock.timers.tick(0);
    p.stop();
    p.start();
    t.mock.timers.tick(0);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(scans, 1, "a restart must not overlap the pending scan");
    t.mock.timers.tick(100);
    finish([]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.tick(SCAN_HIDDEN_MS - 100);
    assert.equal(scans, 2, "the old scan must not postpone the restarted poll");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(changes, 1, "only the restarted scan publishes its result");
  } finally {
    p.stop();
  }
});
