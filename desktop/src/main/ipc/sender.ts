// The sender check on every IPC handler (W01-SEC-05e).
//
// A message is trusted only when it comes from the main frame of a FounderOS
// window, on the web app's own origin (webAppOrigin() in web-target.ts, CR17).
// A subframe (an iframe, the MIOSA viewer), a page the window navigated to
// elsewhere, or a frame that is gone is refused before the handler runs.
// This is upstream's worker/ipc.ts guard, made the one way in: every handler
// is registered through createTrustedIpc, and only for a channel in
// ipc/registry.ts.
//
// No electron import, so the unit tests run under plain Node.

import { LOCAL_PTY_PREFIX, isRegisteredChannel, type FosInvokeChannel, type FosSendChannel } from "./registry";
import { urlOrigin } from "../web-target";

export interface SenderFrameLike {
  url: string;
}

export interface SenderEventLike {
  senderFrame?: SenderFrameLike | null;
  sender: { mainFrame?: unknown };
}

export const REFUSED_SENDER = "Refused: this request did not come from the FounderOS window.";

export function isTrustedSender(event: SenderEventLike, trustedOrigin: string): boolean {
  const frame = event?.senderFrame;
  if (!frame || frame !== event.sender?.mainFrame) return false;
  return urlOrigin(frame.url) === trustedOrigin;
}

export function assertTrustedSender(event: SenderEventLike, trustedOrigin: string): void {
  if (!isTrustedSender(event, trustedOrigin)) throw new Error(REFUSED_SENDER);
}

// The parts of Electron's ipcMain this needs.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyListener = (event: any, ...args: any[]) => any;
export interface IpcMainLike {
  handle(channel: string, listener: AnyListener): void;
  on(channel: string, listener: AnyListener): unknown;
}

type Handler = (event: SenderEventLike, ...args: unknown[]) => unknown;

export interface TrustedIpc {
  handle(channel: FosInvokeChannel, handler: Handler): void;
  on(channel: FosSendChannel, handler: (event: SenderEventLike, ...args: unknown[]) => void): void;
}

// W13's one allowance (W13 §3.2, §4.2 point 4): the BusinessOS desktop
// window's main frame, on the desktop origin, may also call the local PTY
// channels (fos:local-pty:*), and nothing else. Both must hold: the message
// comes from that window's own web contents (not a <webview> guest inside
// it, which could load any page), and from its main frame on its origin.
export interface DesktopSender {
  origin(): string;
  isDesktopContents(sender: unknown): boolean;
}

export function isTrustedDesktopSender(channel: string, event: SenderEventLike, desktop: DesktopSender | undefined): boolean {
  if (!desktop || !channel.startsWith(LOCAL_PTY_PREFIX)) return false;
  const origin = desktop.origin();
  return origin !== "" && desktop.isDesktopContents(event?.sender) && isTrustedSender(event, origin);
}

// trustedOrigin is read on every message, so it always follows the window's
// current web target.
export function createTrustedIpc(ipc: IpcMainLike, trustedOrigin: () => string, desktop?: DesktopSender): TrustedIpc {
  const assertListed = (channel: string) => {
    if (!isRegisteredChannel(channel)) {
      throw new Error(`IPC channel ${channel} is not in ipc/registry.ts`);
    }
  };
  return {
    handle(channel, handler) {
      assertListed(channel);
      ipc.handle(channel, (event: SenderEventLike, ...args: unknown[]) => {
        if (!isTrustedDesktopSender(channel, event, desktop)) assertTrustedSender(event, trustedOrigin());
        return handler(event, ...args);
      });
    },
    on(channel, handler) {
      assertListed(channel);
      ipc.on(channel, (event: SenderEventLike, ...args: unknown[]) => {
        if (!isTrustedSender(event, trustedOrigin())) {
          console.warn(`[ipc] ${channel}: ${REFUSED_SENDER}`);
          return;
        }
        handler(event, ...args);
      });
    },
  };
}
