/** Id formats that cross the IPC boundary. */

/** Terminal sessions, minted by the main process: pty-1, pty-2, ... */
export const PTY_ID_RE = /^pty-\d{1,9}$/;

/** Opaque reference to one provider, account and machine. */
export const MACHINE_KEY_RE = /^[a-f0-9]{64}$/;

/** Chat runs, minted by the main process: run-1, run-2, ... */
export const RUN_ID_RE = /^run-\d{1,9}$/;

/** A Claude Code session id. A UUID can never be mistaken for a CLI flag. */
export const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A workspace id: Paradev's (a UUID today) or one main minted. Plain enough
 * to sit in a deep link without escaping, so it can never smuggle a path or a
 * query into one.
 */
export const WORKSPACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
