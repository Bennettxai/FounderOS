import { ipcMain } from "electron";
import { createTrustedIpc } from "./sender";

declare function webAppOrigin(): string;
declare function setupDatabaseHandlers(): void;
declare function setupWorkerHandlers(ipc: unknown): void;

export function register() {
  // ruleid: fos-ts-ipc-without-sender-check
  ipcMain.handle("db:query", async (_e, sql: string) => sql);
  // ruleid: fos-ts-ipc-without-sender-check
  ipcMain.on("terminal:input", () => undefined);
  const ipc = createTrustedIpc(ipcMain, webAppOrigin);
  // ok: fos-ts-ipc-without-sender-check
  ipc.handle("worker:status", async () => ({ installed: false }));
  // ok: fos-ts-ipc-without-sender-check
  ipcMain.removeHandler("db:query");
  // ruleid: fos-ts-unchecked-ipc-module-wired
  setupDatabaseHandlers();
  // ok: fos-ts-unchecked-ipc-module-wired
  setupWorkerHandlers(ipc);
}
