// S's harness suite in the real main process, hidden (S §3 H1, H4, H6, H9;
// S-H-02, S-H-06, S-H-08, S-H-13). Fake harnesses on a temporary PATH
// (desktop/tests/fixtures/s22/harness/fake-harness under each harness's command
// name) record their argv and env; a fixture HOME stands in for the owner's.
// Every daemon a test starts is ended (Quit completely, then a kill by its
// socket).

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { HOSTILE_PROMPTS } from "../../src/main/terminals/harness/testing";
import seed from "../../src/main/terminals/presets.seed.json";
import { asSubframe, daemonPids, fakeBin, fixtureHome, harnessOutputs, readArgv, startS22, term, worktree, type S22App } from "../fixtures/s22/electron";
import { S22_DEMO_WORKSPACE, S22_WORKSPACE } from "../fixtures/s22/stub";

const CANARY = `S22MAINENV${crypto.randomBytes(4).toString("hex")}`;
/** Secret-shaped names seeded into main's env at launch; none may reach a harness or the daemon. */
const MAIN_SECRETS = [
  "DATABASE_URL",
  "TOKEN_ENCRYPTION_KEY",
  "SECRET_KEY",
  "SESSION_SECRET",
  "AWS_SECRET_ACCESS_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GITHUB_TOKEN",
  "FOS_S22_SECRET",
  "CANOPY_S22_TOKEN",
  "OPTIMAL_ENGINE_API_KEY",
  "GLADOS_S22_SECRET",
  "VITE_S22_KEY",
  "MIOSA_API_KEY",
];
const codex = seed.presets.find((p) => p.id === "codex")!;
const claude = seed.presets.find((p) => p.id === "claude")!;

async function waitArgv(dir: string, n: number): Promise<string[]> {
  await expect.poll(() => harnessOutputs(dir).argv.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(n);
  return harnessOutputs(dir).argv;
}

let a: S22App | null = null;
test.afterEach(async () => {
  await a?.close();
  a = null;
});

test("env: a harness and the daemon get no FounderOS secret from main's env and never the daemon token", async () => {
  const env = Object.fromEntries(MAIN_SECRETS.map((n) => [n, `${CANARY}_${n}`]));
  a = await startS22({ env, bin: fakeBin(["codex"]) });
  const cwd = worktree(a.home, "env");
  const r = await term<{ sessionId: string }>(a.page, "launch", [{ presetId: "codex", prompt: "hello", cwd }]);
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
  const [argv] = await waitArgv(cwd, 1);
  const envFile = argv!.replace(/\.argv$/, ".env");
  await expect.poll(() => fs.existsSync(envFile)).toBe(true);
  const harnessEnv = fs.readFileSync(envFile, "utf8");
  const token = fs.readFileSync(path.join(path.dirname(a.socket), "pty.token"), "utf8").trim();
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(harnessEnv).not.toContain(CANARY);
  expect(harnessEnv).not.toContain(token);
  expect(harnessEnv).not.toContain(a.secret);
  // HOME is the owner's (here the fixture's); the login shell rebuilds the rest.
  expect(harnessEnv).toContain(`HOME=${a.home}`);
  for (const line of harnessEnv.split("\n")) expect(line.startsWith("FOS_"), line).toBe(false);
  // The daemon itself was spawned from the same allowlist.
  const pids = daemonPids(a.socket);
  expect(pids.length).toBe(1);
  const daemonEnv = execFileSync("ps", ["eww", "-o", "command=", "-p", String(pids[0])]).toString();
  expect(daemonEnv).not.toContain(CANARY);
  expect(daemonEnv).not.toContain(token);
  expect(daemonEnv).not.toContain(a.secret);
});

test("prompt corpus: 30 hostile prompts reach the harness byte-identical in argv, none runs as shell code, and NUL is refused", async () => {
  test.setTimeout(240_000);
  expect(HOSTILE_PROMPTS.length).toBe(30);
  a = await startS22({ bin: fakeBin(["codex"]) });
  const root = path.join(a.home, "FounderOS", "worktrees", "app");
  for (const [i, prompt] of HOSTILE_PROMPTS.entries()) {
    const cwd = worktree(a.home, `p${String(i).padStart(2, "0")}`);
    const r = await term<{ sessionId: string }>(a.page, "launch", [{ presetId: "codex", prompt, cwd }]);
    expect(r, `prompt ${i}: ${JSON.stringify(r)}`).toMatchObject({ ok: true });
    const [file] = await waitArgv(cwd, 1);
    const want = prompt === "" ? [...codex.args] : [...codex.args, ...codex.prompt_args, prompt];
    expect(readArgv(file!), `prompt ${i}`).toEqual(want);
    if (r.ok) await term(a.page, "kill", [r.value.sessionId]);
  }
  // The payloads try to create MARKER (and friends) in their folder or home.
  const found = execFileSync("find", [a.home, "-name", "MARKER*"]).toString().trim();
  expect(found).toBe("");
  expect(fs.readdirSync(root).length).toBe(30);
  // NUL never reaches a harness: refused, and nothing ran.
  const nul = worktree(a.home, "nul");
  const r = await term(a.page, "launch", [{ presetId: "codex", prompt: "a\0b", cwd: nul }]);
  expect(r.ok).toBe(false);
  await new Promise((x) => setTimeout(x, 1000));
  expect(harnessOutputs(nul).argv).toEqual([]);
});

test("gate: an iframe sender, a non-operator window and a demo workspace are refused, and no process starts", async () => {
  a = await startS22({ bin: fakeBin(["codex"]) });
  const cwd = worktree(a.home, "gate");
  // A frame inside the window has no window.fos at all.
  const frameBridge = await a.page.evaluate(async () => {
    type Frame = { src: string; onload: () => void; contentWindow: { fos?: unknown } | null };
    const doc = (globalThis as unknown as { document: { createElement(t: string): Frame; body: { appendChild(n: unknown): void } } }).document;
    const f = doc.createElement("iframe");
    await new Promise<void>((r) => {
      f.onload = () => r();
      f.src = "/";
      doc.body.appendChild(f);
    });
    return typeof f.contentWindow?.fos;
  });
  expect(frameBridge).toBe("undefined");
  // And the live handlers refuse a subframe sender before they run.
  for (const ch of ["fos:term:launch", "fos:term:resume", "fos:term:fork", "fos:term:open"]) {
    const res = await asSubframe(a.app, ch, { presetId: "codex", prompt: "x", cwd, workspace: S22_WORKSPACE }, a.stub.url + "/");
    expect(res, ch).not.toBe("ran");
    expect(res, ch).not.toBe("no handler");
  }
  // A demo workspace: the server says not operator.
  await a.page.evaluate((ws) => localStorage.setItem("fos-workspace-id", ws), S22_DEMO_WORKSPACE);
  const demo = await term(a.page, "launch", [{ presetId: "codex", prompt: "x", cwd }]);
  expect(demo.ok).toBe(false);
  // A window that isn't in operator mode (a fresh workspace, so no cached answer).
  a.stub.state.operator = false;
  await a.page.evaluate(() => localStorage.setItem("fos-workspace-id", "6f1c2c4e-1d2b-4b7a-9a8e-0c1d2e3f4a5d"));
  const notOp = await term(a.page, "launch", [{ presetId: "codex", prompt: "x", cwd }]);
  expect(notOp.ok).toBe(false);
  if (!notOp.ok) expect(notOp.error).toMatch(/operator/i);
  await new Promise((x) => setTimeout(x, 1500));
  expect(harnessOutputs(cwd).argv).toEqual([]);
  // No daemon was even needed.
  expect(daemonPids(a.socket)).toEqual([]);
});

/** sha256 over every file's relative path and bytes under the given folders. */
function treeHash(home: string, dirs: string[]): string {
  const h = crypto.createHash("sha256");
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
      const p = path.join(d, e.name);
      const st = fs.lstatSync(p);
      h.update(`${path.relative(home, p)}\0${st.mode}\0${st.mtimeMs}\0`);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) h.update(fs.readFileSync(p));
    }
  };
  for (const d of dirs) walk(path.join(home, d));
  return h.digest("hex");
}

test("configs: launch, resume and fork leave .claude, .codex, .config/opencode and .gemini byte-identical, and main writes nothing under them", async () => {
  const home = fixtureHome();
  const dirs = [".claude", ".codex", ".config/opencode", ".gemini"];
  for (const d of dirs) {
    fs.mkdirSync(path.join(home, d, "nested"), { recursive: true });
    fs.writeFileSync(path.join(home, d, "settings.json"), `{"fixture":"${d}"}\n`);
    fs.writeFileSync(path.join(home, d, "nested", "state.json"), "{}\n");
  }
  const before = treeHash(home, dirs);
  a = await startS22({ home, bin: fakeBin(["claude", "codex", "gemini", "opencode"]) });
  // A spy in main on every fs call that writes, renames or removes.
  await a.app.evaluate((_e, roots) => {
    const fs = process.mainModule!.require("node:fs") as Record<string, unknown> & { promises: Record<string, unknown> };
    const hits: string[] = [];
    (globalThis as unknown as { __s22Writes: string[] }).__s22Writes = hits;
    const under = (p: unknown) => typeof p === "string" && roots.some((r) => p === r || p.startsWith(`${r}/`));
    const wrap = (obj: Record<string, unknown>, names: string[], flagArg?: number) => {
      for (const n of names) {
        const orig = obj[n] as ((...x: unknown[]) => unknown) | undefined;
        if (typeof orig !== "function") continue;
        obj[n] = function (this: unknown, ...args: unknown[]) {
          const writes = flagArg === undefined || /[wa+]/.test(String(args[flagArg] ?? "r"));
          if (writes && (under(args[0]) || under(args[1]))) hits.push(`${n} ${String(args[0])}`);
          return orig.apply(this, args);
        };
      }
    };
    wrap(fs, ["writeFileSync", "appendFileSync", "mkdirSync", "rmSync", "unlinkSync", "renameSync", "copyFileSync", "rmdirSync", "symlinkSync", "chmodSync", "truncateSync", "writeFile", "appendFile", "mkdir", "rm", "unlink", "rename", "copyFile"]);
    wrap(fs, ["openSync", "open"], 1);
    wrap(fs.promises, ["writeFile", "appendFile", "mkdir", "rm", "unlink", "rename", "copyFile", "truncate"]);
    wrap(fs.promises, ["open"], 1);
  }, [...dirs.map((d) => path.join(home, d)), path.join(home, ".s22-control")]);
  const cwd = worktree(home, "configs");
  const l1 = await term<{ sessionId: string }>(a.page, "launch", [{ presetId: "claude", prompt: "hello", cwd }]);
  expect(l1, JSON.stringify(l1)).toMatchObject({ ok: true });
  await waitArgv(cwd, 1);
  const id = l1.ok ? l1.value.sessionId : "";
  const resumed = await term<{ sessionId: string }>(a.page, "resume", [id]);
  expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true });
  await waitArgv(cwd, 2);
  const forked = await term<{ sessionId: string }>(a.page, "fork", [id]);
  expect(forked, JSON.stringify(forked)).toMatchObject({ ok: true });
  const files = await waitArgv(cwd, 3);
  // The three really ran: a fresh id, then resume and fork with it.
  const argvs = files.map(readArgv).sort((x, y) => x.length - y.length);
  expect(argvs.some((v) => v.includes(claude.resume_args![0]!))).toBe(true);
  expect(argvs.some((v) => v.includes(claude.fork_args![claude.fork_args!.length - 1]!))).toBe(true);
  for (const p of ["codex", "gemini", "opencode"]) {
    const c = worktree(home, `cfg-${p}`);
    const r = await term(a.page, "launch", [{ presetId: p, prompt: "hi", cwd: c }]);
    expect(r, `${p}: ${JSON.stringify(r)}`).toMatchObject({ ok: true });
    await waitArgv(c, 1);
  }
  await new Promise((x) => setTimeout(x, 500));
  // The spy sees writes: a control write in main under a watched folder outside the configs.
  await a.app.evaluate((_e, f) => (process.mainModule!.require("node:fs") as typeof import("node:fs")).mkdirSync(f, { recursive: true }), path.join(home, ".s22-control"));
  const writes = await a.app.evaluate(() => (globalThis as unknown as { __s22Writes: string[] }).__s22Writes);
  expect(writes.filter((w) => w.includes(".s22-control")).length).toBe(1);
  expect(writes.filter((w) => !w.includes(".s22-control"))).toEqual([]);
  expect(treeHash(home, dirs)).toBe(before);
});
