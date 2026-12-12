// T-43: the streaming picker materialises only allowlisted paths, and a
// skipped subtree (Orca's settings) is never decoded into a string.

import assert from "node:assert/strict";
import test from "node:test";
import { pickJson, PickError, zero, type Spec } from "./json-pick";

const enc = new TextEncoder();
const SPEC: Spec = {
  obj: {
    repos: { arr: { obj: { id: "string", path: "string" } } },
    worktreeMeta: { map: { obj: { isArchived: "bool" } } },
  },
};

test("settings subtree never decoded", () => {
  const canary = "CANARY_COOKIE_91a";
  const doc = {
    settings: { opencodeSessionCookie: canary, codexManagedAccounts: [{ email: "a@b.co" }], nested: { x: [1, "y\\\"z", { k: canary }] } },
    repos: [{ id: "r1", path: "/Users/x/docs", upstream: canary }],
    sshTargets: [{ host: canary }],
    worktreeMeta: { "r1::/Users/x/wt": { isArchived: true, comment: canary } },
  };
  const text = JSON.stringify(doc);
  const bytes = enc.encode(text);
  const s0 = text.indexOf('"settings"');
  const s1 = text.indexOf(',"repos"');
  const decoded: [number, number][] = [];
  const out = pickJson(bytes, SPEC, { onDecode: (a, b) => decoded.push([a, b]) });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { repos: [{ id: "r1", path: "/Users/x/docs" }], worktreeMeta: { "r1::/Users/x/wt": { isArchived: true } } });
  assert.doesNotMatch(JSON.stringify(out), new RegExp(canary));
  for (const [a, b] of decoded) {
    assert.ok(b <= s0 || a >= s1, `decoded bytes ${a}..${b} inside the settings subtree`);
    assert.doesNotMatch(text.slice(a, b), new RegExp(canary));
  }
  // Only the picked values and the map's key were decoded: 2 + 1.
  assert.equal(decoded.length, 3);
  zero(bytes);
  assert.ok(bytes.every((b) => b === 0));
});

test("syntax errors carry no text", () => {
  const canary = "CANARY_NEAR_ERROR_77";
  for (const bad of [`{"settings":{"k":"${canary}"},`, `{"repos":[{"id":"${canary}"`, `{"a":tru}`, `{"a":1}x`, `{"a":"\u0001"}`]) {
    try {
      pickJson(enc.encode(bad), SPEC);
      assert.fail(`accepted ${bad}`);
    } catch (e) {
      assert.ok(e instanceof PickError);
      assert.equal((e as Error).message, "parse_error");
      assert.doesNotMatch(String((e as Error).stack), new RegExp(canary));
    }
  }
  // Wrong types are left out, not decoded.
  assert.deepEqual(JSON.parse(JSON.stringify(pickJson(enc.encode('{"repos":{"id":"x"}}'), SPEC))), {});
  assert.deepEqual(pickJson(enc.encode('[1,2,"a"]'), { arr: "number" }), [1, 2, undefined]);
  // Depth is bounded.
  assert.throws(() => pickJson(enc.encode("[".repeat(100) + "]".repeat(100)), { arr: "string" }, { maxDepth: 10 }), PickError);
});
