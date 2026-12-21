import assert from "node:assert/strict";
import test from "node:test";
import { CONNECTION_LIMIT_SWITCH, LOOPBACK_HOSTS, liftLoopbackConnectionLimit } from "./connection-limit";

// The local API's long-lived streams must not use up Chromium's six
// connections per host and leave a save queued behind them.

function fakeCommandLine() {
  const calls: Array<[string, string | undefined]> = [];
  return { calls, appendSwitch: (name: string, value?: string) => void calls.push([name, value]) };
}

test("lifts the limit for the loopback host names, once", () => {
  const cl = fakeCommandLine();
  liftLoopbackConnectionLimit(cl);
  assert.deepEqual(cl.calls, [["ignore-connections-limit", "127.0.0.1,localhost"]]);
  assert.equal(CONNECTION_LIMIT_SWITCH, "ignore-connections-limit");
});

test("host names only: Chromium ignores an entry with a port", () => {
  for (const host of LOOPBACK_HOSTS) assert.doesNotMatch(host, /:\d+$/, host);
});

test("never a host off this machine", () => {
  for (const host of LOOPBACK_HOSTS) assert.ok(host === "localhost" || /^127\./.test(host), host);
});
