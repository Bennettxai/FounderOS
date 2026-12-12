// W01-SEC-05h: the packaged binary's fuse wire, read from the build
// `npm run make` produced (out/FounderOS-<platform>-<arch>, or
// FOS_PACKAGED_APP), not the test copy.

import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { FuseState, FuseV1Options, getCurrentFuseWire } from "@electron/fuses";

const desktopDir = path.resolve(__dirname, "../../..");
const appBundle =
  process.env.FOS_PACKAGED_APP || path.join(desktopDir, "out", `FounderOS-${process.platform}-${process.arch}`, "FounderOS.app");
const executable = path.join(appBundle, "Contents", "MacOS", "FounderOS");

test("the packaged binary has RunAsNode, NODE_OPTIONS and --inspect off, and loads only its checked app.asar", async () => {
  expect(fs.existsSync(executable), `no packaged app at ${appBundle}`).toBe(true);
  const wire = await getCurrentFuseWire(executable);
  const state = (o: FuseV1Options) => wire[o];
  expect(state(FuseV1Options.RunAsNode)).toBe(FuseState.DISABLE);
  expect(state(FuseV1Options.EnableNodeOptionsEnvironmentVariable)).toBe(FuseState.DISABLE);
  expect(state(FuseV1Options.EnableNodeCliInspectArguments)).toBe(FuseState.DISABLE);
  expect(state(FuseV1Options.OnlyLoadAppFromAsar)).toBe(FuseState.ENABLE);
  expect(state(FuseV1Options.EnableEmbeddedAsarIntegrityValidation)).toBe(FuseState.ENABLE);

  // Asar integrity needs the hash in Info.plist; packager writes it.
  const plist = fs.readFileSync(path.join(appBundle, "Contents", "Info.plist"), "utf8");
  expect(plist).toContain("ElectronAsarIntegrity");
  expect(plist).toMatch(/<key>Resources\/app\.asar<\/key>\s*<dict>\s*<key>algorithm<\/key>\s*<string>SHA256<\/string>/);
});
