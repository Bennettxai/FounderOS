import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { BASE_ALLOWLIST, buildSessionEnv, readServerEnvKeys } from "../terminals/env";
import fs from "node:fs";
import os from "node:os";

// S-H-01 (S §3 H1, SPEC CR41): the adversarial test of T-10's one env module,
// desktop/src/main/terminals/env.ts. T builds it; S attacks it. A parent env
// full of secret- and code-execution-shaped names yields none of them, the
// allowlisted names pass, workspace variables come only from the workspace,
// and nothing else gets through by case, prefix, NUL or a server .env name.

const CANARY = "S22ENVCANARY";

/** 40 names FounderOS (or a hostile parent) might carry; none may reach a shell. */
export const SECRET_NAMES = [
  "DATABASE_URL",
  "FOS_OPERATOR_SECRET",
  "TOKEN_ENCRYPTION_KEY",
  "SECRET_KEY",
  "SESSION_SECRET",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SESSION_TOKEN",
  "NODE_OPTIONS",
  "NODE_PATH",
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_ENABLE_LOGGING",
  "FOS_PTY_DAEMON_TOKEN",
  "FOS_DATABASE_URL",
  "FOS_MIGRATOR_DSN",
  "CANOPY_TOKEN",
  "OPTIMAL_ENGINE_API_KEY",
  "VITE_API_URL",
  "GLADOS_SESSION_SECRET",
  "npm_config_registry",
  "npm_lifecycle_script",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "STRIPE_SECRET_KEY",
  "MIOSA_API_KEY",
  "GOOGLE_CLIENT_SECRET",
  "REDIS_URL",
  "JWT_SECRET",
  "PGPASSWORD",
  "DYLD_INSERT_LIBRARIES",
  "LD_PRELOAD",
  "BASH_ENV",
  "ENV",
  "ZDOTDIR",
  "PROMPT_COMMAND",
  "GIT_SSH_COMMAND",
  "PYTHONSTARTUP",
  "OAUTH_REFRESH_TOKEN",
] as const;

/** Workspace variables T-10 sets after stripping (never copied from the parent). */
const WORKSPACE_VARS = ["ROOT_PATH", "WORKSPACE_NAME", "WORKSPACE_PATH"].flatMap((v) => ["FOUNDEROS", "SUPERSET", "PARADEV"].map((p) => `${p}_${v}`));

function parent(): Record<string, string> {
  const env: Record<string, string> = {
    HOME: "/Users/owner",
    USER: "owner",
    LOGNAME: "owner",
    SHELL: "/bin/zsh",
    PATH: "/usr/bin:/bin",
    TERM: "dumb",
    COLORTERM: "nope",
    LANG: "en_GB.UTF-8",
    LC_ALL: "en_GB.UTF-8",
    LC_CTYPE: "UTF-8",
    TMPDIR: "/var/folders/xx/T/",
    SSH_AUTH_SOCK: "/private/tmp/com.apple.launchd.x/Listeners",
    __CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x2",
  };
  for (const n of SECRET_NAMES) env[n] = `${CANARY}_${n}`;
  // The same secrets in other cases and with workspace prefixes from the parent.
  env.database_url = `${CANARY}_lower`;
  env.Fos_Operator_Secret = `${CANARY}_mixed`;
  for (const w of WORKSPACE_VARS) env[w] = `${CANARY}_parent_${w}`;
  env.ORCA_ROOT_PATH = `${CANARY}_orca`;
  return env;
}

test("40 secret-shaped names in the parent: none reaches the session env", () => {
  assert.equal(SECRET_NAMES.length, 40);
  assert.equal(new Set(SECRET_NAMES).size, 40);
  const env = buildSessionEnv({ parent: parent(), shell: "/bin/zsh" });
  for (const n of SECRET_NAMES) assert.equal(n in env, false, n);
  assert.doesNotMatch(JSON.stringify(env), new RegExp(CANARY));
});

test("allowlisted names pass, with TERM, COLORTERM, SHELL and PATH set by the module", () => {
  const env = buildSessionEnv({ parent: parent(), shell: "/bin/bash" });
  for (const n of ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "SSH_AUTH_SOCK", "__CF_USER_TEXT_ENCODING"]) {
    assert.equal(env[n], parent()[n], n);
  }
  assert.equal(env.SHELL, "/bin/bash");
  assert.equal(env.TERM, "xterm-256color");
  assert.equal(env.COLORTERM, "truecolor");
  for (const d of ["/usr/bin", "/bin", "/opt/homebrew/bin"]) assert.ok(env.PATH.split(":").includes(d), d);
});

test("only allowlisted, LC_* and workspace names come out", () => {
  const allowed = new Set<string>([...BASE_ALLOWLIST, ...WORKSPACE_VARS, "ORCA_ROOT_PATH", "ORCA_WORKTREE_PATH"]);
  const env = buildSessionEnv({
    parent: parent(),
    shell: "/bin/zsh",
    workspace: { rootPath: "/Users/owner/code/app", name: "app", path: "/Users/owner/FounderOS/worktrees/app/x", orca: true },
  });
  for (const k of Object.keys(env)) assert.ok(allowed.has(k) || /^LC_[A-Z_]+$/.test(k), `unexpected ${k}`);
});

test("workspace variables come only from the workspace, never from the parent", () => {
  const none = buildSessionEnv({ parent: parent(), shell: "/bin/zsh" });
  for (const w of [...WORKSPACE_VARS, "ORCA_ROOT_PATH"]) assert.equal(w in none, false, w);
  const ws = buildSessionEnv({ parent: parent(), shell: "/bin/zsh", workspace: { rootPath: "/r", name: "n", path: "/p" } });
  assert.equal(ws.FOUNDEROS_ROOT_PATH, "/r");
  assert.equal(ws.PARADEV_WORKSPACE_PATH, "/p");
  assert.equal(ws.SUPERSET_WORKSPACE_NAME, "n");
  assert.equal("ORCA_ROOT_PATH" in ws, false);
});

test("a server .env name is stripped even when it is an allowlisted one, and its value is never read", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fos-s22-env-"));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, `export LANG=${CANARY}_value\nSSH_AUTH_SOCK=${CANARY}_sock\n# comment\nTOKEN_ENCRYPTION_KEY=${CANARY}\n`);
  const keys = readServerEnvKeys(file);
  assert.deepEqual(keys, ["LANG", "SSH_AUTH_SOCK", "TOKEN_ENCRYPTION_KEY"]);
  assert.doesNotMatch(JSON.stringify(keys), new RegExp(CANARY));
  const env = buildSessionEnv({ parent: parent(), shell: "/bin/zsh", serverEnvKeys: keys });
  assert.equal("LANG" in env, false);
  assert.equal("SSH_AUTH_SOCK" in env, false);
  assert.deepEqual(readServerEnvKeys(path.join(dir, "missing")), []);
});

test("values carrying NUL are dropped; nothing in the result carries NUL", () => {
  const p = parent();
  p.LANG = "en\0GB";
  p.HOME = "/Users/owner\0/evil";
  const env = buildSessionEnv({ parent: p, shell: "/bin/zsh", workspace: { rootPath: "/r\0", name: "n", path: "/p" } });
  assert.equal("LANG" in env, false);
  for (const [k, v] of Object.entries(env)) assert.ok(!k.includes("\0") && !v.includes("\0"), k);
  assert.equal("FOUNDEROS_ROOT_PATH" in env, false);
});

test("PATH has no relative entry, even when the parent's has one", () => {
  const p = parent();
  p.PATH = `node_modules/.bin:.:/usr/bin::bin:${p.PATH}`;
  const env = buildSessionEnv({ parent: p, shell: "/bin/zsh" });
  for (const d of env.PATH.split(":")) assert.ok(path.isAbsolute(d), `relative PATH entry ${JSON.stringify(d)}`);
});
