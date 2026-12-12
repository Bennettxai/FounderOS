// T-24: a project folder realpaths inside home, exists and is a git repo.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runGit } from "./git";
import { checkProjectFolder, insideHome, machineHeaders } from "./projects";

function tempHome(): { home: string; outside: string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fos-proj-")));
  const home = path.join(root, "home");
  const outside = path.join(root, "outside");
  fs.mkdirSync(home);
  fs.mkdirSync(outside);
  return { home, outside };
}

const realpath = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

async function gitInit(dir: string, home: string) {
  fs.mkdirSync(dir, { recursive: true });
  const r = await runGit(["init", "-q", "-b", "main"], { cwd: dir, home });
  assert.equal(r.code, 0);
}

test("refuses folder outside home", async () => {
  const { home, outside } = tempHome();
  await gitInit(path.join(outside, "repo"), home);
  const deps = { home, realpath, git: runGit };
  assert.deepEqual(await checkProjectFolder(path.join(outside, "repo"), deps), { ok: false, reason: "outside_home" });
  // A symlink inside home pointing out is still outside.
  fs.symlinkSync(path.join(outside, "repo"), path.join(home, "link"));
  assert.deepEqual(await checkProjectFolder(path.join(home, "link"), deps), { ok: false, reason: "outside_home" });
  assert.deepEqual(await checkProjectFolder(path.join(home, "nope"), deps), { ok: false, reason: "missing" });
  assert.deepEqual(await checkProjectFolder("relative/path", deps), { ok: false, reason: "missing" });
  assert.deepEqual(await checkProjectFolder(home, deps), { ok: false, reason: "home_itself" });
  fs.mkdirSync(path.join(home, "plain"));
  assert.deepEqual(await checkProjectFolder(path.join(home, "plain"), deps), { ok: false, reason: "not_git" });
  await gitInit(path.join(home, "app"), home);
  fs.mkdirSync(path.join(home, "app", "src"));
  // A subfolder answers the repo's top level.
  assert.deepEqual(await checkProjectFolder(path.join(home, "app", "src"), deps), { ok: true, path: path.join(home, "app") });
});

test("inside home and the machine header", () => {
  assert.equal(insideHome("/Users/a/x", "/Users/a"), true);
  assert.equal(insideHome("/Users/ab", "/Users/a"), false);
  assert.equal(insideHome("/Users", "/Users/a"), false);
  assert.deepEqual(machineHeaders("0193a1b2-c3d4-7e5f-8a6b-000000000d01"), { "X-FOS-Machine-ID": "0193a1b2-c3d4-7e5f-8a6b-000000000d01" });
  assert.deepEqual(machineHeaders("x; y"), {});
  assert.deepEqual(machineHeaders(null), {});
});
