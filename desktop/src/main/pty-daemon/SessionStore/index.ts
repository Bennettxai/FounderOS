// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/SessionStore/index.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: exports the ring and limit types.

export { SessionLimitError, SessionStore } from "./SessionStore";
export type { AddOptions, RingChunk, Session, SessionStoreOptions } from "./SessionStore";
export { clearSnapshot, readSnapshot, serializeSessions, SNAPSHOT_VERSION, writeSnapshot } from "./snapshot";
export type { HandoffSnapshot, SerializedSession, SerializeOptions } from "./snapshot";
