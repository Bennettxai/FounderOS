// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/Pty/index.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: none.

export { adoptFromFd, drainPendingKills, spawn } from "./Pty";
export type { AdoptOptions, DisposeOptions, Pty, PtyOnData, PtyOnExit, SpawnOptions } from "./Pty";
