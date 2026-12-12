// X32: `npm run make` skips macOS signing and notarization cleanly without
// Apple credentials, and turns each on only when its variables are all set.

import assert from "node:assert/strict";
import test from "node:test";

import { macSigning } from "../scripts/mac-signing.ts";

test("no APPLE_* env: unsigned, no notarization, and it says so", () => {
  const result = macSigning({});
  assert.equal(result.osxSign, undefined);
  assert.equal(result.osxNotarize, undefined);
  assert.match(result.notes.join("\n"), /signing skipped: APPLE_IDENTITY is not set/);
  assert.match(result.notes.join("\n"), /notarization skipped/);
});

test("APPLE_ID alone does not sign with an unnamed identity", () => {
  const result = macSigning({ APPLE_ID: "dev@example.test", APPLE_PASSWORD: "x", APPLE_TEAM_ID: "T" });
  assert.equal(result.osxSign, undefined);
  assert.equal(result.osxNotarize, undefined);
});

test("APPLE_IDENTITY signs with the hardened runtime; notarization names what is missing", () => {
  const result = macSigning({ APPLE_IDENTITY: "Developer ID Application: Test (T)", APPLE_ID: "dev@example.test" });
  assert.equal(result.osxSign?.identity, "Developer ID Application: Test (T)");
  assert.deepEqual(result.osxSign?.optionsForFile(), {
    entitlements: "./resources/entitlements.mac.plist",
    hardenedRuntime: true,
  });
  assert.equal(result.osxNotarize, undefined);
  assert.match(result.notes.join("\n"), /notarization skipped: APPLE_PASSWORD, APPLE_TEAM_ID not set/);
});

test("every APPLE_* variable set: signed and notarized", () => {
  const result = macSigning({
    APPLE_IDENTITY: "Developer ID Application: Test (T)",
    APPLE_ID: "dev@example.test",
    APPLE_PASSWORD: "app-specific",
    APPLE_TEAM_ID: "T",
  });
  assert.deepEqual(result.osxNotarize, { appleId: "dev@example.test", appleIdPassword: "app-specific", teamId: "T" });
});
