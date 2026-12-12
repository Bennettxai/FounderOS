// W02-22: the refreshed packaged build carries the real icon everywhere it
// shows: the .app's CFBundleIconFile, the DMG's volume icon (attached
// read-only and hidden), and the tray template files, each byte for byte the
// generated file in resources/icons (W02-02).

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { appBundle, desktopDir, resourcesDir, tempDir } from "./launch";

const icons = path.join(desktopDir, "resources", "icons");
const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

test("the .app's icon file is resources/icons/icon.icns", () => {
  const plist = fs.readFileSync(path.join(appBundle, "Contents", "Info.plist"), "utf8");
  const m = /<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
  expect(m, "CFBundleIconFile in Info.plist").not.toBeNull();
  const name = m![1].endsWith(".icns") ? m![1] : `${m![1]}.icns`;
  expect(sha(path.join(resourcesDir, name))).toBe(sha(path.join(icons, "icon.icns")));
});

test("the tray template files are the generated ones", () => {
  for (const f of ["tray-icon.png", "tray-icon@2x.png"]) {
    expect(sha(path.join(resourcesDir, "icons", f)), f).toBe(sha(path.join(icons, f)));
  }
});

test("the DMG's volume icon is icon.icns (attached read-only, never shown)", () => {
  test.skip(process.platform !== "darwin", "macOS DMG");
  const dmgDir = path.join(desktopDir, "out", "make");
  const dmgs: string[] = [];
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".dmg")) dmgs.push(p);
    }
  };
  walk(dmgDir);
  expect(dmgs.length, `a .dmg under ${dmgDir}`).toBeGreaterThan(0);
  const mount = tempDir("dmg");
  execFileSync("hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount, dmgs[0]], { stdio: "pipe" });
  try {
    expect(sha(path.join(mount, ".VolumeIcon.icns"))).toBe(sha(path.join(icons, "icon.icns")));
  } finally {
    execFileSync("hdiutil", ["detach", mount, "-quiet"], { stdio: "pipe" });
  }
});
