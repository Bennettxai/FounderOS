#!/usr/bin/env node
// T-53: the harness threat-model tests T hands to S's gate (T §3.13):
// `npm --prefix desktop run test:harness-threats`. Each row is a threat
// control and the tests that prove it. A test named here that doesn't exist
// yet fails the bundle by name, so a missing test can't pass quietly.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const desktop = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const bgo = path.join(desktop, "backend-go");

const TS = [
  ["T-10", "src/main/terminals/env.test.ts"],
  ["T-13", "src/main/terminals/ipc.test.ts"],
  ["T-30", "src/main/terminals/presets.test.ts"],
  ["T-31", "src/main/terminals/harness/launch.test.ts"],
  ["T-33", "src/main/terminals/harness/no-config-writes.test.ts"],
  ["T-35", "src/main/terminals/harness/launch.test.ts"],
  ["T-43", "src/main/terminals/importer/sql.test.ts"],
  ["T-43", "src/main/terminals/importer/json-pick.test.ts"],
  ["T-44", "src/main/terminals/importer/canary.test.ts"],
];
const GO = [
  ["T-30", "TestSeedNineteen"],
  ["T-30", "TestPresetHasNoEnvColumn"],
  ["T-30", "TestPresetRejectsBypassFlags"],
  ["T-34", "TestHarnessesOffWhenHosted"],
  ["T-34", "TestHarnessesOffWhenNotLoopback"],
  ["T-34", "TestHarnessesEnvCannotForceOn"],
  ["T-35", "TestGuestRootedLaunchRefused"],
  ["T-39", "TestLocalTerminalNeverShareable"],
  ["T-40", "TestMirrorOutputOnly"],
  ["T-40", "TestMirrorWorkspaceVisibility"],
  ["T-54", "TestBridgeRejectsWithoutOperatorSecret"],
  ["T-54", "TestBridgeRouteAbsentHosted"],
];

const missing = [];
const tsFiles = [...new Set(TS.map(([, f]) => f))];
for (const f of tsFiles) if (!fs.existsSync(path.join(desktop, f))) missing.push(f);
const goDir = path.join(bgo, "internal/founderos/terminals");
const goText = fs.existsSync(goDir) ? fs.readdirSync(goDir).filter((n) => n.endsWith("_test.go")).map((n) => fs.readFileSync(path.join(goDir, n), "utf8")).join("\n") : "";
const goNames = [...new Set(GO.map(([, n]) => n))];
for (const n of goNames) if (!new RegExp(`func ${n}\\(`).test(goText)) missing.push(`go ${n}`);

let failed = missing.length > 0;
for (const m of missing) console.error(`harness-threats: missing ${m}`);

const present = tsFiles.filter((f) => fs.existsSync(path.join(desktop, f)));
if (present.length) {
  const r = spawnSync(path.join(desktop, "node_modules/.bin/tsx"), ["--test", ...present], { cwd: desktop, stdio: "inherit" });
  failed ||= r.status !== 0;
}
const goPresent = goNames.filter((n) => new RegExp(`func ${n}\\(`).test(goText));
if (goPresent.length) {
  const env = { ...process.env, FOS_TEST_DB_PREFIX: process.env.FOS_TEST_DB_PREFIX || "fos_term_threats" };
  const r = spawnSync("go", ["test", "./internal/founderos/terminals", "-count=1", "-run", `^(${goPresent.join("|")})$`], { cwd: bgo, stdio: "inherit", env });
  failed ||= r.status !== 0;
  const h = spawnSync("go", ["test", "-tags", "fos_hosted", "./internal/founderos/terminals", "-count=1", "-run", "^TestBridgeRouteAbsentHosted$"], { cwd: bgo, stdio: "inherit", env });
  failed ||= h.status !== 0;
}
console.log(failed ? "harness-threats: FAIL" : "harness-threats: every control's tests pass");
process.exit(failed ? 1 : 0);
