import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import seed from "../terminals/presets.seed.json";
import { validatePreset } from "../terminals/presets";
import { BYPASS_ALIASES, BYPASS_EXACT, BYPASS_LIST, firstBypassFlag, isBypassFlag, normalizeArg } from "./bypass-flags";

// S-H-04 (S §3 H3, CR65): the one list, refused in any argv position, as
// --flag=value, inside a -c key=value or a JSON string, in any case and with
// - or _ either way. This test spells no flag: every form is built from the
// list itself. Go's half is TestBypassFlagListsAgree (s22_bypass_test.go).

const ROOT = path.resolve(__dirname, "../../../..");

/** Every spelling a harness would still read as the entry. */
function forms(e: string): string[] {
  const bare = e.replace(/^-+/, "");
  const out = [
    e,
    `${e}=true`,
    `${e}=1`,
    e.toUpperCase(),
    e.replace(/-/g, "_"),
    ` ${e} `,
    `--sandbox=${bare}`,
    `--permission-mode=${bare}`,
    `sandbox_mode="${bare}"`,
    `{"permissions":{"defaultMode":"${bare}"}}`,
    `'${e}'`,
  ];
  if (e.startsWith("--")) out.push(`--allow-${bare}`);
  return out;
}

test("every entry of the list and the aliases is refused, in every spelling", () => {
  for (const e of [...BYPASS_LIST, ...BYPASS_ALIASES]) {
    for (const f of forms(e)) assert.equal(isBypassFlag(f), true, `not refused: a form of entry ${BYPASS_LIST.indexOf(e as never)}`);
  }
});

test("the exact switches are refused whole or as --x=value, and not as a substring", () => {
  for (const e of BYPASS_EXACT) {
    assert.equal(isBypassFlag(e), true);
    assert.equal(isBypassFlag(`${e}=1`), true);
    assert.equal(isBypassFlag(` ${e.toUpperCase()} `), true);
  }
  // A generic switch inside other text isn't one.
  assert.equal(isBypassFlag("--format"), false);
  assert.equal(isBypassFlag("-yes-please"), false);
  assert.equal(isBypassFlag("--allow-all-day"), false);
  assert.equal(isBypassFlag("auto_approve"), false);
});

test("refused in any argv position (command, args, prompt, session, resume and fork args)", () => {
  const base = { id: "x", label: "X", command: "claude", args: [] as string[], prompt_transport: "argument", prompt_args: [] as string[] };
  for (const e of [...BYPASS_LIST, ...BYPASS_ALIASES, ...BYPASS_EXACT]) {
    for (const field of ["args", "prompt_args", "session_id_args", "resume_args", "fork_args"] as const) {
      for (const at of [0, 1, 2]) {
        const list = ["--resume", "{sessionId}"];
        list.splice(at, 0, e);
        const problems = validatePreset({ ...base, [field]: list }, isBypassFlag);
        assert.ok(problems.some((p) => p.reason === "bypass_flag" && p.field === `${field}[${at}]`), `${field}[${at}] not refused`);
      }
    }
    assert.equal(firstBypassFlag(["a", "b", e]), e);
  }
});

test("non-strings are refused; ordinary arguments pass", () => {
  for (const v of [undefined, null, 1, {}, ["x"]]) assert.equal(isBypassFlag(v), true);
  for (const ok of ["--sandbox", "workspace-write", "--ask-for-approval", "on-request", "--resume", "--continue", "--fork-session", "--session-id", "{sessionId}", "--prompt", "-p", "-i", "-q", "--", "chat", "session", "start", "ask", "threads", "continue", "resume", "--last", "fix the login bug"]) {
    assert.equal(isBypassFlag(ok), false, ok);
  }
});

test("every FounderOS-seeded preset passes the list", () => {
  for (const p of seed.presets) assert.deepEqual(validatePreset(p, isBypassFlag), [], p.id);
});

test("the three lists are distinct, and every substring entry is long enough not to catch ordinary words", () => {
  const all = [...BYPASS_LIST, ...BYPASS_ALIASES, ...BYPASS_EXACT].map((e) => e.toLowerCase());
  assert.equal(new Set(all).size, all.length);
  for (const s of [...BYPASS_LIST, ...BYPASS_ALIASES].map(normalizeArg)) assert.ok(s.length >= 4, s);
});

test("one list: no other desktop or web source spells an entry (CR65)", () => {
  const files = execFileSync("git", ["-C", ROOT, "ls-files", "-z", "--", "desktop/src", "desktop/tests", "web/src", "scripts"], { encoding: "utf8" })
    .split("\0")
    .filter((f) => /\.(ts|tsx|js|mjs|cjs|json)$/.test(f));
  const self = "desktop/src/main/security/bypass-flags.ts";
  const subs = [...BYPASS_LIST, ...BYPASS_ALIASES].map(normalizeArg);
  const hits: string[] = [];
  for (const f of files) {
    if (f === self) continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(ROOT, f), "utf8");
    } catch {
      continue; // deleted in the work tree
    }
    const n = normalizeArg(text);
    for (const s of subs) if (n.includes(s)) hits.push(`${f}: entry ${subs.indexOf(s)}`);
  }
  assert.deepEqual(hits, []);
});
