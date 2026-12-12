// Wires W13 into the main process (registered from index.ts): the operator
// secret and header, the desktop and Canopy windows, This Mac's terminal and
// files. Every handler goes through createTrustedIpc (ipc/sender.ts) with the
// desktop window's one allowance for fos:local-pty:*.

import { app, ipcMain, session } from "electron";
import os from "os";
import path from "path";
import { createTrustedIpc, type SenderEventLike } from "../ipc/sender";
import { currentWebOrigin, getMainWindow } from "../window";
import { desktopSender, getCanopyWindow, setupDesktopWindowHandlers } from "../desktop-window";
import { registerLocalPty, localPtyEnv, systemLoginShell } from "../terminal/local-pty";
import { ptyCore } from "../terminal/pty-manager";
import { registerLocalFs } from "../local-fs/ipc";
import { createLocalBrowserView, navigateLocalBrowserView, registerLocalBrowserIpc } from "../security/browser-local-main";
import { registerBrowserView } from "../browser-view/host";
import { resolveFounderOSHomeDir } from "../ipc";
import { urlOrigin } from "../web-target";
import { machineIdFor } from "../terminals/machine";
import {
  checkOperator,
  createOperatorSecretSource,
  devSecretFile,
  installOperatorHeader,
  type OperatorSecretSource,
} from "./operator";

let source: OperatorSecretSource | null = null;

// The secret for this launch. `own` is true when the app starts its own
// local server (it then makes the secret and passes it to that server).
export function operatorSecretSource(own: boolean): OperatorSecretSource {
  source ??= createOperatorSecretSource({ own, file: devSecretFile(process.env, app.getAppPath()) });
  return source;
}

export function setupW13(opts: { apiUrl: string; ownServer: boolean }): void {
  const secrets = operatorSecretSource(opts.ownServer);
  const apiOrigin = urlOrigin(opts.apiUrl);

  // The header only on W13's paths of the API origin, only from FounderOS's
  // own windows (the main window and the Canopy window).
  installOperatorHeader({
    webRequest: session.defaultSession.webRequest as never,
    apiOrigin: () => apiOrigin,
    secret: () => secrets.current(),
    isFounderOSContents: (id) => {
      const main = getMainWindow();
      const canopy = getCanopyWindow();
      return (!!main && !main.isDestroyed() && main.webContents.id === id) || (!!canopy && canopy.webContents.id === id);
    },
    // T-24, Q-T-8: Terminals' routes also get this Mac's machine id.
    machineFor: machineIdFor,
  });

  // The check before any local PTY or file call: the server's answer for
  // this session's cookies, with the header main holds and the workspace
  // the window named (W12-29: never in a demo workspace).
  const isOperator = async (_event: SenderEventLike, workspace: string | null): Promise<boolean> =>
    checkOperator(
      opts.apiUrl,
      secrets.current(),
      (url, init) => session.defaultSession.fetch(url, { ...init, credentials: "include" }) as never,
      workspace,
    );

  const ipc = createTrustedIpc(ipcMain, currentWebOrigin, desktopSender);
  setupDesktopWindowHandlers(ipc, () => apiOrigin);
  registerLocalPty(ipc, {
    core: ptyCore,
    isOperator,
    home: () => os.homedir(),
    defaultCwd: async () => {
      const home = await resolveFounderOSHomeDir();
      const real = path.resolve(home);
      const h = os.homedir();
      return real === h || real.startsWith(h + path.sep) ? real : h;
    },
    shell: systemLoginShell,
    env: localPtyEnv,
  });
  registerLocalFs(ipc, { root: resolveFounderOSHomeDir, isOperator });
  // S-E-01: Settings' "Clear local browser data", operator only.
  registerLocalBrowserIpc(ipc, { isOperator });
  // C-52: browser_local canvas windows, operator only (browser-view/host.ts).
  registerBrowserView(ipc, { isOperator, window: getMainWindow, create: createLocalBrowserView, navigate: navigateLocalBrowserView });
}
