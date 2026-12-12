import { shell } from "electron";
import { openExternalSafely } from "./ipc/open-external";

export function onNavigate(url: string) {
  // ruleid: fos-ts-open-external-unchecked
  void shell.openExternal(url);
  // ruleid: fos-ts-open-external-unchecked
  void shell.openPath(url);
  // ok: fos-ts-open-external-unchecked
  void openExternalSafely(url, (u) => shell.openExternal(u));
}
