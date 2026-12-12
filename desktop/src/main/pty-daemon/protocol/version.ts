// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/protocol/version.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: protocol 3 (hello carries the daemon token, output
// carries seq); the daemon's own version lives here, not in package.json.
//
// Protocol versioning. Increment on breaking changes.
//
// v2 (Paradev): framing is [u32 totalLen][u32 jsonLen][JSON][payload];
//     input and output bytes ride in the payload tail.
// v3 (FounderOS): v2's framing; `hello` carries the 32-byte token (T-03,
//     S §6 H10), every `output` carries a per-session monotonic `seq`, and
//     `subscribe` answers with the serialized screen first (T-02).

export const CURRENT_PROTOCOL_VERSION = 3 as const;
export const SUPPORTED_PROTOCOL_VERSIONS: readonly number[] = [3];

/**
 * The daemon bundle's version. The supervisor compares it with the one its
 * own bundle carries: a lower running version starts the update handoff
 * (T-07). The bundle build (vite.pty-daemon.config.ts) may bake another value
 * in with `define`, which is how T-07's test makes two bundles that differ
 * only in version. It is never read from env at run time.
 */
declare const __FOS_PTY_DAEMON_VERSION__: string | undefined;
export const PTY_DAEMON_VERSION: string =
  typeof __FOS_PTY_DAEMON_VERSION__ === "string" ? __FOS_PTY_DAEMON_VERSION__ : "2.2.0";

/** Compares dotted versions; negative when a < b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
