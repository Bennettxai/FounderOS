// The shell's own IPC (W02-18, W02-19), behind the sender check
// (ipc/sender.ts, W01-SEC-05e) like every other handler:
// - shell:set-window-background: the page's --g-bg on a ground change;
//   main accepts only #rrggbb (window-background.ts).
// - shell:server-retry: the "can't reach your server" page's Retry. Main
//   reruns the D9 check and loads the web app from the server when it
//   passes; otherwise the page gets the new reason and error.
// - shell:server-get, shell:server-set, shell:server-test (W15-08): the
//   /connect page's address form. get names the address in force and where it
//   came from (env, file, default); test checks one from the main process
//   (/health, then the web app); set saves it to <userData>/server.json and
//   opens the window on it, unless FOUNDEROS_API_URL is set, which wins.

import type { TrustedIpc } from "./sender";
import type { ConnectReason } from "../web-target";
import type { ServerSource, TestResult } from "../server-address";

export type RetryResult = { ok: true } | { ok: false; reason: ConnectReason; error: string; server: string };

export type ServerInfo = { url: string; source: ServerSource; defaultUrl: string };
export type SetResult = { ok: true; url: string; active: string; envWins: boolean; loaded?: RetryResult } | { ok: false; error: string };

export interface ShellDeps {
  setWindowBackground(colour: unknown): string;
  retryServer(): Promise<RetryResult>;
  getServer?(): ServerInfo;
  setServer?(url: unknown): Promise<SetResult>;
  testServer?(url: unknown): Promise<TestResult>;
}

export function setupShellHandlers(ipc: TrustedIpc, deps: ShellDeps): void {
  ipc.handle("shell:set-window-background", (_event, colour) => deps.setWindowBackground(colour));
  ipc.handle("shell:server-retry", () => deps.retryServer());
  if (deps.getServer && deps.setServer && deps.testServer) {
    const { getServer, setServer, testServer } = deps;
    ipc.handle("shell:server-get", () => getServer());
    ipc.handle("shell:server-set", (_event, url) => setServer(url));
    ipc.handle("shell:server-test", (_event, url) => testServer(url));
  }
}
