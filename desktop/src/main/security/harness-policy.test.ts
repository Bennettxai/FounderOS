import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import seedFile from "../terminals/presets.seed.json";
import { SEED_PRESETS } from "../terminals/presets";
import { planLaunch } from "../terminals/harness/launch";
import {
  checkHarnessCwd,
  checkPromptArg,
  checkShellCwd,
  createHarnessPolicy,
  GUARDED_DEFAULTS,
  PlaceRegistry,
  seededPresetProblems,
  type Places,
} from "./harness-policy";
import { BYPASS_LIST } from "./bypass-flags";

// S-H-03 (H2), S-H-05 and the policy T's launcher calls. A fixture home in a
// temp folder; the owner's real home is never used.

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-s22-cwd-")));
  const home = path.join(root, "home");
  const d = (rel: string) => {
    const p = path.join(home, rel);
    fs.mkdirSync(p, { recursive: true });
    return p;
  };
  const worktrees = d("FounderOS/worktrees");
  const wt = d("FounderOS/worktrees/app/feature-x");
  const project = d("code/app");
  const unregistered = d("code/other");
  d("FounderOS/run");
  d(".ssh");
  d("Library/Application Support");
  const etcLink = path.join(home, "code", "etc-link");
  fs.symlinkSync("/etc", etcLink);
  const outLink = path.join(project, "escape");
  fs.symlinkSync(root, outLink);
  const runLink = path.join(project, "run-link");
  fs.symlinkSync(path.join(home, "FounderOS/run"), runLink);
  const places: Places = { worktreesRoot: worktrees, projects: [project] };
  return { root, home, worktrees, wt, project, unregistered, etcLink, outLink, runLink, places };
}

test("cwd: home root, /, the run folder, ~/.ssh, ~/Library, a link to /etc and an unregistered folder are refused", () => {
  const f = fixture();
  const cases: [string, string][] = [
    [f.home, "home_itself"],
    ["/", "root"],
    [path.join(f.home, "FounderOS/run"), "forbidden"],
    [path.join(f.home, ".ssh"), "forbidden"],
    [path.join(f.home, "Library"), "forbidden"],
    [path.join(f.home, "Library/Application Support"), "forbidden"],
    [f.etcLink, "outside_home"],
    [f.outLink, "outside_home"],
    [f.runLink, "forbidden"],
    [f.unregistered, "not_registered"],
    [f.worktrees, "worktrees_root"],
    [path.join(f.home, "missing"), "missing"],
    ["relative/path", "missing"],
    ["/tmp\0x", "missing"],
  ];
  for (const [cwd, code] of cases) {
    const r = checkHarnessCwd(cwd, f.places, { home: f.home });
    assert.equal(r.ok, false, cwd);
    assert.equal(!r.ok && r.code, code, cwd);
  }
});

test("cwd: a worktree and an imported project's path pass, as their realpath", () => {
  const f = fixture();
  for (const ok of [f.wt, f.project, path.join(f.project)]) {
    const r = checkHarnessCwd(ok, f.places, { home: f.home });
    assert.deepEqual(r, { ok: true, realpath: fs.realpathSync(ok) });
  }
  // A link inside home that resolves into a registered place is that place.
  const link = path.join(f.home, "shortcut");
  fs.symlinkSync(f.wt, link);
  assert.deepEqual(checkHarnessCwd(link, f.places, { home: f.home }), { ok: true, realpath: f.wt });
});

test("cwd: a registered place that is home, outside home or forbidden registers nothing", () => {
  const f = fixture();
  const bad: Places = { worktreesRoot: f.home, projects: [f.root, path.join(f.home, ".ssh"), "relative"] };
  for (const cwd of [f.wt, f.project, path.join(f.home, ".ssh")]) assert.equal(checkHarnessCwd(cwd, bad, { home: f.home }).ok, false, cwd);
});

test("shell cwd (the daemon's plain open): home and its folders pass; the forbidden folders and outside home don't", () => {
  const f = fixture();
  for (const ok of [f.home, f.project, f.unregistered]) assert.equal(checkShellCwd(ok, { home: f.home }).ok, true, ok);
  for (const no of ["/", f.etcLink, path.join(f.home, ".ssh"), path.join(f.home, "Library"), path.join(f.home, "FounderOS/run"), f.runLink]) {
    assert.equal(checkShellCwd(no, { home: f.home }).ok, false, no);
  }
});

test("the place registry is machine-wide and keeps absolute paths only", () => {
  const r = new PlaceRegistry();
  r.set("ws1", ["/a", "relative", "/b"]);
  r.add("ws2", "/c");
  r.add("ws2", "nope");
  assert.deepEqual(r.projects().sort(), ["/a", "/b", "/c"]);
  r.set("ws1", []);
  assert.deepEqual(r.projects(), ["/c"]);
});

test("seeded presets: every FounderOS seed uses its harness's guarded default", () => {
  assert.equal(seedFile.presets.length, 19);
  assert.deepEqual(Object.keys(GUARDED_DEFAULTS).sort(), seedFile.presets.map((p) => p.id).sort());
  for (const p of [...seedFile.presets, ...SEED_PRESETS]) assert.deepEqual(seededPresetProblems(p), [], p.id);
  // Codex runs sandboxed with on-request approvals; Claude Code with no permission-mode flag.
  const codex = SEED_PRESETS.find((p) => p.id === "codex")!;
  assert.deepEqual(codex.args, ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"]);
  const claude = SEED_PRESETS.find((p) => p.id === "claude")!;
  assert.ok(![...claude.args, ...(claude.prompt_args ?? [])].some((a) => /permission/i.test(a)));
});

test("seeded presets: the check catches a loosened seed", () => {
  const codex = seedFile.presets.find((p) => p.id === "codex")!;
  assert.notDeepEqual(seededPresetProblems({ ...codex, args: ["--sandbox", BYPASS_LIST[2], "--ask-for-approval", "on-request"] }), []);
  assert.notDeepEqual(seededPresetProblems({ ...codex, args: [] }), []);
  const claude = seedFile.presets.find((p) => p.id === "claude")!;
  assert.notDeepEqual(seededPresetProblems({ ...claude, args: ["--permission-mode", "acceptEdits"] }), []);
  assert.notDeepEqual(seededPresetProblems({ ...claude, resume_args: ["--resume", BYPASS_LIST[0]] }), []);
  assert.notDeepEqual(seededPresetProblems({ ...claude, prompt_args: ["--permission-mode=plan"] }), []);
  assert.notDeepEqual(seededPresetProblems({ id: "new-one", args: [] }), []);
});

test("a prompt starting with a dash is refused unless the preset ends its prompt args with --", () => {
  const bare = { prompt_transport: "argument", prompt_args: [] as string[] };
  const ended = { prompt_transport: "argument", prompt_args: ["--"] };
  assert.equal(checkPromptArg(bare, BYPASS_LIST[0]).ok, false);
  assert.equal(checkPromptArg(bare, "-c touch MARKER").ok, false);
  assert.equal(checkPromptArg(ended, BYPASS_LIST[0]).ok, true);
  assert.equal(checkPromptArg(bare, "fix the bug -- now").ok, true);
  assert.equal(checkPromptArg({ prompt_transport: "stdin" }, "-x").ok, true);
  assert.equal(checkPromptArg(bare, undefined).ok, true);
  // Which seeds take a dash-led prompt safely today.
  const unsafe = seedFile.presets.filter((p) => !checkPromptArg(p, "-x").ok).map((p) => p.id);
  assert.ok(unsafe.includes("claude"));
  assert.ok(!unsafe.includes("codex"));
});

test("createHarnessPolicy is T's HarnessPolicy: planLaunch refuses a bad cwd, a bypass preset and a planted binary, and plans a good launch", async () => {
  const f = fixture();
  const bin = path.join(f.home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const real = path.join(bin, "fake-harness");
  fs.writeFileSync(real, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const planted = path.join(f.wt, "node_modules", ".bin");
  fs.mkdirSync(planted, { recursive: true });
  fs.writeFileSync(path.join(planted, "fake-harness"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const policy = createHarnessPolicy({ home: f.home, pathDirs: () => [planted, "node_modules/.bin", bin], places: () => f.places });
  const preset = { id: "x", label: "X", command: "fake-harness", args: [], prompt_transport: "argument" as const, prompt_args: ["--"] };
  const deps = (cwd: string) => ({ operator: true, env: {}, policy, loginShell: "/bin/zsh", cwd, newUuid: () => "00000000-0000-4000-8000-000000000000" });
  const good = await planLaunch({ workspaceId: "w", presetId: "x", prompt: "$(touch MARKER)" }, preset, deps(f.wt));
  assert.equal(good.ok, true);
  assert.equal(good.ok && good.plan.binary, real);
  assert.deepEqual(good.ok && good.plan.argv.slice(-3), [real, "--", "$(touch MARKER)"]);
  const home = await planLaunch({ workspaceId: "w", presetId: "x" }, preset, deps(f.home));
  assert.equal(!home.ok && home.code, "cwd");
  const loose = await planLaunch({ workspaceId: "w", presetId: "x" }, { ...preset, args: [BYPASS_LIST[1]] }, deps(f.wt));
  assert.equal(!loose.ok && loose.code, "preset");
  const onlyPlanted = createHarnessPolicy({ home: f.home, pathDirs: () => [planted], places: () => f.places });
  const p2 = await planLaunch({ workspaceId: "w", presetId: "x" }, preset, { ...deps(f.wt), policy: onlyPlanted });
  assert.equal(!p2.ok && p2.code, "binary");
});
