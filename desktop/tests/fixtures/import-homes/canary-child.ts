// Run in a fresh process with open-hook.cjs: builds a fixture home, runs the
// whole preview, and prints the fixture's canaries and never-read paths, the
// guard's opens and the preview, for canary.test.ts to check.

import { buildFixtureHome } from "./build";
import { recordingGuard } from "./guard";
import { execMinimal } from "./exec";
import { runGit } from "../../../src/main/terminals/git";
import { fakeIsBypassFlag } from "../../../src/main/terminals/harness/testing";
import { buildPreview } from "../../../src/main/terminals/importer/preview";

const fx = buildFixtureHome();
const guard = recordingGuard(fx.home);
const mark = (globalThis as { __fosOpenLogMark?: () => number }).__fosOpenLogMark?.() ?? -1;
buildPreview({ guard, git: runGit, home: fx.home, machineId: "0193a1b2-c3d4-7e5f-8a6b-0000000000aa", isBypassFlag: fakeIsBypassFlag, exec: execMinimal(fx.home) }).then((p) => {
  process.stdout.write(JSON.stringify({ mark, home: fx.home, canary: fx.canary, neverRead: fx.neverRead, guardOpens: guard.opens, preview: p }) + "\n");
});
