// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/protocol/index.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: also exports LIMITS, the clamps and the version helpers.

export { decodeFrame, encodeFrame, FrameDecoder, MAX_FRAME_BYTES } from "./framing";
export type { HandoffMessage, UpgradeAckMessage, UpgradeNakMessage } from "./handoff";
export type * from "./messages";
export { CLIENT_MESSAGE_TYPES, SERVER_MESSAGE_TYPES, LIMITS, clampCols, clampRows } from "./messages";
export { CURRENT_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS, PTY_DAEMON_VERSION, compareVersions } from "./version";
