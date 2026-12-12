import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createBackgroundSetter,
  creationBackground,
  defaultWindowBackground,
  GROUND_BG,
  isWindowColour,
  readStoredBackground,
  windowStatePath,
  writeStoredBackground,
} from "./window-background";

// W02-18: the window background follows the ground.

const glassBase = fs.readFileSync(path.resolve(__dirname, "../../../web/src/styles/glass-base.css"), "utf8");

function gBg(selector: string): string {
  const start = glassBase.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} not in glass-base.css`);
  const block = glassBase.slice(start, glassBase.indexOf("}", start));
  const m = /--g-bg:\s*(#[0-9a-f]{6})\s*;/i.exec(block);
  assert.ok(m, `no --g-bg in ${selector}`);
  return m[1].toLowerCase();
}

test("the two defaults are the grey and white grounds' --g-bg tokens", () => {
  assert.equal(GROUND_BG.grey, gBg(":root[data-ground]"));
  assert.equal(GROUND_BG.white, gBg(":root[data-ground='white']"));
  assert.equal(defaultWindowBackground(true), "#18191d");
  assert.equal(defaultWindowBackground(false), "#e8e8eb");
});

test("only #rrggbb is accepted", () => {
  assert.equal(isWindowColour("#18191d"), true);
  for (const bad of ["rgb(1, 2, 3)", "#fff", "#18191dff", "#18191D".toLowerCase() + "0", "x".repeat(100), "", "18191d", "#gggggg", null, 42, undefined]) {
    assert.equal(isWindowColour(bad), false, String(bad));
  }
});

test("the file is written at 0600 and read back; junk reads as nothing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fos-winbg-"));
  assert.equal(readStoredBackground(dir), undefined);
  assert.equal(creationBackground(dir, true), "#18191d");
  assert.equal(creationBackground(dir, false), "#e8e8eb");
  writeStoredBackground(dir, "#030304");
  assert.equal(fs.statSync(windowStatePath(dir)).mode & 0o777, 0o600);
  assert.equal(readStoredBackground(dir), "#030304");
  assert.equal(creationBackground(dir, false), "#030304");
  assert.throws(() => writeStoredBackground(dir, "red"));
  fs.writeFileSync(windowStatePath(dir), '{"backgroundColor":"javascript:1"}');
  assert.equal(readStoredBackground(dir), undefined);
  fs.writeFileSync(windowStatePath(dir), "not json");
  assert.equal(readStoredBackground(dir), undefined);
});

test("the setter applies at once, refuses junk, and stores once per burst", async () => {
  const applied: string[] = [];
  const written: string[] = [];
  const setter = createBackgroundSetter({
    window: () => ({ setBackgroundColor: (c: string) => applied.push(c), isDestroyed: () => false }),
    userData: "/nowhere",
    debounceMs: 30,
    write: (_d, c) => written.push(c),
  });
  assert.equal(setter.set("#E8E8EB"), "#e8e8eb");
  setter.set("#18191d");
  setter.set("#030304");
  assert.deepEqual(applied, ["#e8e8eb", "#18191d", "#030304"]);
  assert.throws(() => setter.set("rgb(0,0,0)"), /#rrggbb/);
  assert.throws(() => setter.set("#fff"));
  assert.throws(() => setter.set("a".repeat(100)));
  assert.equal(applied.length, 3);
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(written, ["#030304"]);
  setter.set("#e8e8eb");
  setter.flush();
  assert.deepEqual(written, ["#030304", "#e8e8eb"]);
});
