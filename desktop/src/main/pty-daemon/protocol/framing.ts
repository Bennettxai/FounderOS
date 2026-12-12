// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/pty-daemon/src/protocol/framing.ts
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes: the frame cap is exported; error messages name no bytes.
//
// Length-prefixed binary frames over a SOCK_STREAM socket.
//
// Wire layout:
//
//   [u32 BE totalLen] [u32 BE jsonLen] [json bytes (UTF-8)] [payload bytes]
//                     └────── totalLen counts everything from here ──────┘
//
// `payloadLen = totalLen - 4 - jsonLen` (implicit). A frame with `jsonLen
// === totalLen - 4` carries no payload: every control message looks exactly
// like that. PTY input and output bytes ride in the payload tail rather than
// being base64-stuffed inside the JSON.

const HEADER_BYTES = 4;
const INNER_JSON_LEN_BYTES = 4;
/** Hard cap; a peer that sends more is cut off. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

export interface DecodedFrame {
  message: unknown;
  /** Optional binary tail: `null` when the frame carries only JSON. */
  payload: Uint8Array | null;
}

export function encodeFrame(message: unknown, payload?: Uint8Array): Buffer {
  const jsonBytes = Buffer.from(JSON.stringify(message), "utf8");
  const payloadLen = payload?.byteLength ?? 0;
  const totalLen = INNER_JSON_LEN_BYTES + jsonBytes.byteLength + payloadLen;
  const out = Buffer.alloc(HEADER_BYTES + totalLen);
  out.writeUInt32BE(totalLen, 0);
  out.writeUInt32BE(jsonBytes.byteLength, HEADER_BYTES);
  jsonBytes.copy(out, HEADER_BYTES + INNER_JSON_LEN_BYTES);
  if (payload && payload.byteLength > 0) out.set(payload, HEADER_BYTES + INNER_JSON_LEN_BYTES + jsonBytes.byteLength);
  return out;
}

/**
 * Streaming decoder. Feed bytes with `push`; take completed frames with
 * `drain`. Throws on an oversized or malformed frame, so a misbehaving peer
 * can't exhaust memory or make the reader run off the end.
 */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
  }

  drain(): DecodedFrame[] {
    const out: DecodedFrame[] = [];
    while (this.buf.length >= HEADER_BYTES) {
      const totalLen = this.buf.readUInt32BE(0);
      if (totalLen > MAX_FRAME_BYTES) throw new Error(`frame too large: ${totalLen} bytes`);
      if (totalLen < INNER_JSON_LEN_BYTES) throw new Error(`frame too small: ${totalLen} bytes`);
      if (this.buf.length < HEADER_BYTES + totalLen) break;
      const jsonLen = this.buf.readUInt32BE(HEADER_BYTES);
      if (jsonLen > totalLen - INNER_JSON_LEN_BYTES) throw new Error("frame json length exceeds the frame");
      const jsonStart = HEADER_BYTES + INNER_JSON_LEN_BYTES;
      const payloadStart = jsonStart + jsonLen;
      const frameEnd = HEADER_BYTES + totalLen;
      let message: unknown;
      try {
        message = JSON.parse(this.buf.subarray(jsonStart, payloadStart).toString("utf8"));
      } catch {
        // V8's SyntaxError quotes the text around the error; never pass it on.
        throw new Error("frame json is malformed");
      }
      let payload: Uint8Array | null = null;
      if (payloadStart < frameEnd) {
        // Copy out of the streaming buffer so the caller holds a stable view.
        const view = this.buf.subarray(payloadStart, frameEnd);
        payload = new Uint8Array(view.length);
        payload.set(view, 0);
      }
      out.push({ message, payload });
      this.buf = this.buf.subarray(frameEnd);
    }
    return out;
  }
}

/** One-shot decode of a buffer holding exactly one complete frame (tests). */
export function decodeFrame(buf: Buffer): DecodedFrame {
  if (buf.length < HEADER_BYTES + INNER_JSON_LEN_BYTES) throw new Error("short frame");
  const totalLen = buf.readUInt32BE(0);
  if (buf.length !== HEADER_BYTES + totalLen) throw new Error("frame length mismatch");
  const d = new FrameDecoder();
  d.push(buf);
  const [frame] = d.drain();
  if (!frame) throw new Error("short frame");
  return frame;
}
