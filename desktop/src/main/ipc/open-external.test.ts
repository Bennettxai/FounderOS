import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { isSafeExternalUrl, openExternalSafely } from "./open-external";

// W01-SEC-05f: only https: and mailto: leave the app.

test("https and mailto are allowed", () => {
  for (const url of ["https://founderos.example/docs", "https://accounts.google.com/o/oauth2?x=1", "mailto:hello@example.com"]) {
    assert.equal(isSafeExternalUrl(url), true, url);
  }
});

test("file, smb, javascript, http, data and custom schemes are refused", () => {
  for (const url of [
    "file:///etc/passwd",
    "file:///Applications/Calculator.app",
    "smb://attacker.example/share",
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "http://example.com",
    "data:text/html,<script>alert(1)</script>",
    "vscode://file/etc/passwd",
    "ms-msdt:/id",
    "founderos://auth/callback?token=x",
    "x-apple.systempreferences:com.apple.preference",
    "",
    "not a url",
    " https://example.com",
  ]) {
    assert.equal(isSafeExternalUrl(url), false, url);
  }
  assert.equal(isSafeExternalUrl(undefined), false);
  assert.equal(isSafeExternalUrl(42), false);
  assert.equal(isSafeExternalUrl(`https://example.com/${"a".repeat(9000)}`), false, "too long");
});

test("openExternalSafely calls the opener only for safe URLs", async () => {
  const opened: string[] = [];
  const open = async (u: string) => void opened.push(u);
  assert.equal(await openExternalSafely("smb://x/y", open), false);
  assert.equal(await openExternalSafely("https://example.com/", open), true);
  assert.deepEqual(opened, ["https://example.com/"]);
});

test("main never calls shell.openExternal except through this check, and never shell.openPath", () => {
  const mainDir = path.resolve(__dirname, "..");
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [path.join(dir, e.name)] : [],
    );
  const offenders: string[] = [];
  for (const file of walk(mainDir)) {
    const rel = path.relative(mainDir, file);
    const src = fs.readFileSync(file, "utf8");
    if (/\bopenPath\(/.test(src)) offenders.push(`${rel}: openPath`);
    for (const line of src.split("\n")) {
      // The only allowed form hands shell.openExternal to openExternalSafely.
      if (/shell\.openExternal\(/.test(line) && !/openExternalSafely\(.*\(u\) => shell\.openExternal\(u\)\)/.test(line)) {
        offenders.push(`${rel}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});
