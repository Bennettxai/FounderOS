// The packaged tests drive the app with Playwright, which attaches to the
// main process through Node's inspector (`--inspect=0`). The shipped build
// has that fuse off (W01-SEC-05h), so the tests run a clone of the built .app
// in a temporary folder with exactly one fuse flipped back on,
// EnableNodeCliInspectArguments, and every other fuse, the asar and its
// integrity hash as shipped. fuses.spec.ts reads the shipped binary itself,
// never this copy.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FuseV1Options, FuseVersion, flipFuses } from "@electron/fuses";

let copy: Promise<string> | null = null;

// Returns the copy's executable (Contents/MacOS/FounderOS).
export function inspectableCopy(appBundle: string): Promise<string> {
  copy ??= (async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fos-pkg-copy-"));
    const dest = path.join(dir, path.basename(appBundle));
    // An APFS clone: instant, and no extra disk.
    execFileSync("cp", ["-cR", appBundle, dest]);
    const executable = path.join(dest, "Contents", "MacOS", "FounderOS");
    await flipFuses(executable, {
      version: FuseVersion.V1,
      resetAdHocDarwinSignature: process.platform === "darwin" && process.arch === "arm64",
      [FuseV1Options.EnableNodeCliInspectArguments]: true,
    });
    return executable;
  })();
  return copy;
}
