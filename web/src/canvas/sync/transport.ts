import type { Ack, OpBatch, Reject, RemoteEvent } from '../types';

/**
 * The one interface the engine saves through (C §3.12). The engine applies
 * its own ops at once, sends each gesture as one batch, rolls back on a
 * `reject`, and folds remote batches in by seq. A transport only moves
 * batches:
 *
 * - `RestTransport` (C-82, P1): `POST /canvas/{space_id}/ops`, the `canvas`
 *   SSE topic plus `GET ops?after=`, and the retry queue for network
 *   failures (0.5 s doubling to 30 s, full jitter). A network failure is
 *   retried inside `send`, never answered as a reject; only the server's
 *   K3 reject is a `Reject`.
 * - M's `SocketTransport` (P4): the same interface over K3 frames.
 *
 * The transport contract test (C-82) runs one suite against both.
 */
export interface Transport {
  /** Commit one batch. Resolves with the server's ack (durable) or reject; retries network failures itself. */
  send(batch: OpBatch): Promise<Ack | Reject>;
  /**
   * Committed batches from anyone (own batches included; the engine skips
   * those it sent), and snapshots when a resume falls outside the journal.
   * Returns an unsubscribe.
   */
  onRemote(cb: (e: RemoteEvent) => void): () => void;
  /** Deliver, through `onRemote`, everything after `lastSeq` (a gap, a reconnect, a second tab). */
  resume(lastSeq: number): Promise<void>;
  /** Saving state for the top bar ("Saving", "Not saved, retrying"). Optional. */
  onStatus?(cb: (s: TransportStatus) => void): () => void;
  /** Stop listening and give up queued retries. Optional. */
  close?(): void;
}

export type TransportStatus = { pending: number; retrying: boolean };
