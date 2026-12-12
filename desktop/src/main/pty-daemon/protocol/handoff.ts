// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/protocol/handoff.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: none.
//
// Handoff protocol, daemon to successor only. Travels over the Node IPC
// channel in the successor's inherited stdio. Never exposed to clients.

export interface UpgradeAckMessage {
  type: "upgrade-ack";
  successorPid: number;
}

export interface UpgradeNakMessage {
  type: "upgrade-nak";
  reason: string;
}

/** Successor to predecessor over the control channel. */
export type HandoffMessage = UpgradeAckMessage | UpgradeNakMessage;
