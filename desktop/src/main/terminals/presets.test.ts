// T-30 (the desktop half): the 19 seeds as data, plain labels, no env field
// anywhere, and the validator refusing what S's list names. The Go half
// (TestSeedNineteen, TestPresetHasNoEnvColumn, TestPresetRejectsBypassFlags)
// lives with the Go terminals package.

import assert from "node:assert/strict";
import test from "node:test";
import seed from "./presets.seed.json";
import { fakeIsBypassFlag } from "./harness/testing";
import { launchArgs, SEED_PRESETS, validatePreset } from "./presets";

const IDS = ["claude", "amp", "codex", "gemini", "mastracode", "opencode", "omp", "pi", "copilot", "vibe", "kimi", "grok", "cursor-agent", "droid", "polygraph", "kiro", "agy", "fx", "hermes"];

test("nineteen seeds, Paradev's ids", () => {
  assert.equal(SEED_PRESETS.length, 19);
  assert.deepEqual(SEED_PRESETS.map((p) => p.id), IDS);
  for (const p of SEED_PRESETS) {
    assert.deepEqual(validatePreset(p, fakeIsBypassFlag), [], p.id);
    assert.equal(p.builtin, true);
  }
});

test("no env anywhere", () => {
  const text = JSON.stringify(seed);
  assert.doesNotMatch(text, /"env/i);
  const probs = validatePreset({ ...SEED_PRESETS[0], env: { A: "1" } }, fakeIsBypassFlag);
  assert.deepEqual(probs, [{ field: "env", reason: "env_not_allowed" }]);
  assert.deepEqual(validatePreset({ ...SEED_PRESETS[0], env_json: "{}" }, fakeIsBypassFlag), [{ field: "env_json", reason: "env_not_allowed" }]);
});

test("labels are plain text", () => {
  for (const p of SEED_PRESETS) {
    assert.match(p.label, /^[A-Za-z0-9 ]+$/, p.id);
    assert.ok(!/icon|logo|svg|png/i.test(JSON.stringify(p)), p.id);
  }
});

test("bypass flags rejected in any field and position", () => {
  const base = SEED_PRESETS[0]!;
  for (const field of ["args", "prompt_args", "session_id_args", "resume_args", "fork_args", "resume_latest_args"] as const) {
    for (const bad of [["--fake-loosen"], ["x", "--fake-loosen"], ["--fake-skip-checks=yes"]]) {
      const probs = validatePreset({ ...base, [field]: bad }, fakeIsBypassFlag);
      assert.ok(probs.some((p) => p.reason === "bypass_flag" && p.field.startsWith(field)), `${field} ${JSON.stringify(bad)}`);
    }
  }
  assert.ok(validatePreset({ ...base, command: "rm -rf" }, fakeIsBypassFlag).some((p) => p.field === "command"));
});

test("launch args: base, session id, then prompt args and the prompt", () => {
  const claude = SEED_PRESETS[0]!;
  assert.deepEqual(launchArgs(claude, { prompt: "p", sessionId: "id" }), ["--session-id", "id", "p"]);
  const codex = SEED_PRESETS.find((p) => p.id === "codex")!;
  assert.deepEqual(launchArgs(codex, { prompt: "p" }).slice(-2), ["--", "p"]);
  const amp = SEED_PRESETS.find((p) => p.id === "amp")!;
  assert.deepEqual(launchArgs(amp, { prompt: "p" }), [], "stdin prompts never go in argv");
});
