// macOS signing and notarization for `npm run make` (forge.config.ts).
//
// Both need Apple credentials that this build does not have yet (BLOCKERS.md,
// X32 signing). Without them the build skips both cleanly and says so: the
// result is an unsigned app, which runs on the machine that built it.
//
//   APPLE_IDENTITY   "Developer ID Application: <name> (<team>)" in the
//                    keychain. Turns signing on (hardened runtime, the
//                    entitlements in resources/entitlements.mac.plist).
//   APPLE_ID, APPLE_PASSWORD (app-specific), APPLE_TEAM_ID
//                    Turn notarization on, for a signed build only.

export interface MacSigning {
  osxSign?: {
    identity: string;
    optionsForFile: () => { entitlements: string; hardenedRuntime: boolean };
  };
  osxNotarize?: { appleId: string; appleIdPassword: string; teamId: string };
  notes: string[];
}

const ENTITLEMENTS = "./resources/entitlements.mac.plist";

function set(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

export function macSigning(env: NodeJS.ProcessEnv = process.env): MacSigning {
  const identity = set(env, "APPLE_IDENTITY");
  if (!identity) {
    return {
      notes: [
        "macOS signing skipped: APPLE_IDENTITY is not set, so the app is unsigned (blocked on Apple credentials, BLOCKERS.md X32).",
        "macOS notarization skipped: it needs a signed app.",
      ],
    };
  }
  const osxSign: MacSigning["osxSign"] = {
    identity,
    optionsForFile: () => ({ entitlements: ENTITLEMENTS, hardenedRuntime: true }),
  };
  const appleId = set(env, "APPLE_ID");
  const appleIdPassword = set(env, "APPLE_PASSWORD");
  const teamId = set(env, "APPLE_TEAM_ID");
  if (!appleId || !appleIdPassword || !teamId) {
    const missing = [
      ["APPLE_ID", appleId],
      ["APPLE_PASSWORD", appleIdPassword],
      ["APPLE_TEAM_ID", teamId],
    ]
      .filter(([, value]) => !value)
      .map(([key]) => key)
      .join(", ");
    return {
      osxSign,
      notes: [
        "macOS signing on (APPLE_IDENTITY).",
        `macOS notarization skipped: ${missing} not set.`,
      ],
    };
  }
  return {
    osxSign,
    osxNotarize: { appleId, appleIdPassword, teamId },
    notes: ["macOS signing on (APPLE_IDENTITY).", "macOS notarization on (APPLE_ID, APPLE_TEAM_ID)."],
  };
}
