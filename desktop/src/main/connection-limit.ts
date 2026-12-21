// No per-host connection cap for the API on this Mac.
//
// Chromium opens at most six HTTP/1.1 connections to one host at a time and
// queues the rest, and every FounderOS window shares that pool. A window
// keeps several streams to the API open for as long as it lives (the
// workspace events, notifications and each open chat thread), and the hidden
// Quick Chat popup holds its own set from launch. Six of them fill the pool,
// and every request after that waits for a stream to close: a Save spins and
// never reaches the server.
//
// Electron's --ignore-connections-limit lifts the cap for the hosts it names.
// It takes host names only: an entry with a port is ignored. Only loopback
// names go in, so a remote server keeps Chromium's usual limit. It must be
// set before the app is ready.

export const CONNECTION_LIMIT_SWITCH = "ignore-connections-limit";

export const LOOPBACK_HOSTS = ["127.0.0.1", "localhost"] as const;

/** Call with app.commandLine before app "ready". */
export function liftLoopbackConnectionLimit(commandLine: { appendSwitch(name: string, value?: string): void }): void {
  commandLine.appendSwitch(CONNECTION_LIMIT_SWITCH, LOOPBACK_HOSTS.join(","));
}
