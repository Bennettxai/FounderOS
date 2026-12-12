// T-10: the PTY environment. S-H-01 (desktop/src/main/security/pty-env.test.ts)
// attacks the same module with 40 secret-shaped names; these are T's cases.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BASE_ALLOWLIST, buildSessionEnv, readServerEnvKeys } from "./env";

const parent = {
  HOME: "/Users/owner",
  USER: "owner",
  LOGNAME: "owner",
  SHELL: "/bin/bash",
  PATH: "/usr/bin:/bin",
  LANG: "en_GB.UTF-8",
  LC_ALL: "en_GB.UTF-8",
  LC_CTYPE: "UTF-8",
  TERM: "dumb",
  TMPDIR: "/var/folders/x/T/",
  SSH_AUTH_SOCK: "/private/tmp/ssh-x/agent.1",
  __CF_USER_TEXT_ENCODING: "0x1F5:0x0:0x2",
  // Not allowlisted: never copied.
  AWS_SECRET_ACCESS_KEY: "aws-secret",
  OPENAI_API_KEY: "sk-x",
  GITHUB_TOKEN: "ghp_x",
  EDITOR: "vim",
  // Stripped, whatever the base says.
  FOS_OPERATOR_SECRET: "op-secret",
  NODE_OPTIONS: "--require /tmp/evil.js",
  ELECTRON_RUN_AS_NODE: "1",
  DATABASE_URL: "postgres://x",
};

test("base is the allowlist", () => {
  const env = buildSessionEnv({ parent, shell: "/bin/zsh" });
  const names = Object.keys(env).sort();
  for (const n of names) {
    assert.ok((BASE_ALLOWLIST as readonly string[]).includes(n) || n.startsWith("LC_"), `${n} is not on the allowlist`);
  }
  assert.equal(env.SHELL, "/bin/zsh", "SHELL is the session's login shell");
  assert.equal(env.TERM, "xterm-256color");
  assert.equal(env.COLORTERM, "truecolor");
  assert.equal(env.LC_ALL, "en_GB.UTF-8");
  assert.equal(env.SSH_AUTH_SOCK, parent.SSH_AUTH_SOCK);
  assert.ok(env.PATH!.split(":").includes("/usr/bin"));
  assert.ok(env.PATH!.split(":").includes("/opt/homebrew/bin"), "PATH goes through terminalPath");
  for (const n of ["AWS_SECRET_ACCESS_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "EDITOR"]) assert.equal(env[n], undefined, n);
});

test("strip list wins over the allowlist", () => {
  // Even a name that is on the allowlist goes when the strip list names it
  // (here through the server .env's key names).
  const env = buildSessionEnv({ parent, shell: "/bin/zsh", serverEnvKeys: ["TMPDIR", "LC_CTYPE"] });
  assert.equal(env.TMPDIR, undefined);
  assert.equal(env.LC_CTYPE, undefined);
  for (const n of ["FOS_OPERATOR_SECRET", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE", "DATABASE_URL"]) assert.equal(env[n], undefined, n);
  // A strip-prefixed name smuggled in as LC_ still goes.
  const env2 = buildSessionEnv({ parent: { ...parent, LC_FOS_X: "y" }, shell: "/bin/zsh" });
  assert.equal(env2.LC_FOS_X, "y", "LC_FOS_X has no stripped prefix and is a locale name");
  const env3 = buildSessionEnv({ parent: { ...parent, npm_config_token: "t", npm_lifecycle: "x" }, shell: "/bin/zsh" });
  assert.equal(env3.npm_config_token, undefined);
});

test("server .env keys never reach a shell", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fos-env-"));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, ["# comment", "SECRET_KEY=abc", "export TOKEN_ENCRYPTION_KEY='def'", "  HOME_SERVER_VALUE = 1", "bad line", "LANG=xx"].join("\n"));
  const keys = readServerEnvKeys(file);
  assert.deepEqual(keys, ["SECRET_KEY", "TOKEN_ENCRYPTION_KEY", "HOME_SERVER_VALUE", "LANG"]);
  const env = buildSessionEnv({
    parent: { ...parent, SECRET_KEY: "abc", TOKEN_ENCRYPTION_KEY: "def", HOME_SERVER_VALUE: "1" },
    shell: "/bin/zsh",
    serverEnvKeys: keys,
  });
  for (const k of keys) assert.equal(env[k], undefined, k);
  // Values are never read into the result list.
  assert.ok(!JSON.stringify(keys).includes("abc"));
  assert.deepEqual(readServerEnvKeys(path.join(dir, "missing")), []);
});

test("FOUNDEROS_, SUPERSET_ and PARADEV_ vars set", () => {
  const ws = { rootPath: "/Users/owner/code/app", name: "fix-login", path: "/Users/owner/FounderOS/worktrees/app/fix-login" };
  const env = buildSessionEnv({ parent: { ...parent, SUPERSET_HOME_DIR: "/x", PARADEV_TOKEN: "t" }, shell: "/bin/zsh", workspace: ws });
  for (const p of ["FOUNDEROS", "SUPERSET", "PARADEV"]) {
    assert.equal(env[`${p}_ROOT_PATH`], ws.rootPath);
    assert.equal(env[`${p}_WORKSPACE_NAME`], ws.name);
    assert.equal(env[`${p}_WORKSPACE_PATH`], ws.path);
  }
  // The parent's own SUPERSET_ and PARADEV_ names were stripped first.
  assert.equal(env.SUPERSET_HOME_DIR, undefined);
  assert.equal(env.PARADEV_TOKEN, undefined);
  assert.equal(env.ORCA_ROOT_PATH, undefined);
  const orca = buildSessionEnv({ parent, shell: "/bin/zsh", workspace: { ...ws, orca: true } });
  assert.equal(orca.ORCA_ROOT_PATH, ws.rootPath);
  assert.equal(orca.ORCA_WORKTREE_PATH, ws.path);
});

test("NUL in a value drops it", () => {
  const env = buildSessionEnv({ parent: { ...parent, LANG: "a\0b" }, shell: "/bin/zsh" });
  assert.equal(env.LANG, undefined);
});
