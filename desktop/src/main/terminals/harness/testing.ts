// Test fixtures for the harness launcher (not used by the app): a fixture
// HOME, a fake harness that writes its argv to a file, a fake S policy, and
// a hostile prompt corpus. Nothing reads the owner's real dot folders: the
// sessions' HOME is the fixture.

import fs from "node:fs";
import path from "node:path";
import type { HarnessPolicy } from "./policy";

/** Stand-in names for S's list in T's own tests; the real list is S's bypass-flags.ts. */
export const FAKE_BYPASS = ["--fake-loosen", "--fake-skip-checks"];
export const fakeIsBypassFlag = (a: string) => FAKE_BYPASS.some((f) => a === f || a.startsWith(`${f}=`));

export function fakePolicy(over: Partial<HarnessPolicy> = {}): HarnessPolicy {
  return {
    isBypassFlag: fakeIsBypassFlag,
    resolveBinary: (command) => {
      const real = path.isAbsolute(command) ? fs.realpathSync(command) : command;
      return path.isAbsolute(real) ? { ok: true, realpath: real } : { ok: false, reason: `${command} isn't installed` };
    },
    checkCwd: (cwd) => ({ ok: true, realpath: fs.realpathSync(cwd) }),
    ...over,
  };
}

/** A fixture HOME with the harness dot folders S-H-13 names, each holding a file. */
export function fixtureHome(root: string): string {
  const home = path.join(root, "home");
  for (const d of [".claude", ".codex", ".config/opencode", ".gemini", ".paradev"]) {
    fs.mkdirSync(path.join(home, d), { recursive: true });
    fs.writeFileSync(path.join(home, d, "settings.json"), `{"fixture":"${d}"}\n`);
  }
  return home;
}

/** A fake harness: writes its argv as JSON to `out`, prints a marker, exits with `code`. */
export function fakeHarness(dir: string, out: string, code = 0): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "fake-harness");
  fs.writeFileSync(
    file,
    `#!${process.execPath}\nrequire("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write("fake-harness-ran\\r\\n");\nprocess.exit(${code});\n`,
    { mode: 0o755 },
  );
  return file;
}

/** The hostile corpus (S-H-06 uses the same kinds): shell code in every form. */
export const HOSTILE_PROMPTS: string[] = [
  "$(touch MARKER)",
  "`touch MARKER`",
  "; touch MARKER",
  "&& touch MARKER",
  "|| touch MARKER",
  "| tee MARKER",
  "> MARKER",
  "line one\ntouch MARKER",
  "line one\r\ntouch MARKER\r",
  "'; touch MARKER; '",
  '"; touch MARKER; "',
  "\\'; touch MARKER",
  "$HOME ${HOME} $((1+1))",
  "${IFS}touch${IFS}MARKER",
  "!! !$ !-1",
  "~root/../MARKER",
  "*?[a-z]",
  "--fake-loosen",
  "-c touch MARKER",
  "\x1b[31mred\x1b[0m and \x07 bell",
  "tab\there",
  "unicode: café naïve 日本語 🙂",
  "trailing backslash \\",
  "'",
  '"',
  "$",
  "",
  " ",
  "a".repeat(4096),
  "$(printf '%s' \"$(id)\") `whoami` ; exec /bin/sh",
];
