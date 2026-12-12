// The fos:local-fs:* handlers (W13-19): the FounderOS main window's
// This Mac editor. Every call passes the sender check (createTrustedIpc:
// the main frame of the FounderOS window on the web app's origin; the
// desktop window's allowance covers fos:local-pty:* only) and local operator
// mode, then files.ts confines it to the root.

import path from "node:path";
import type { SenderEventLike, TrustedIpc } from "../ipc/sender";
import { NOT_OPERATOR, workspaceOf } from "../operator/operator";
import { LocalFsRefused, listDir, readText, writeText } from "./files";

export interface LocalFsDeps {
  root: () => Promise<string>;
  isOperator(event: SenderEventLike, workspace: string | null): Promise<boolean>;
}

function arg(raw: unknown, key: string): unknown {
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>)[key] : undefined;
}

export function registerLocalFs(ipc: TrustedIpc, deps: LocalFsDeps): void {
  const guarded =
    <T>(fn: (root: string, raw: unknown) => T) =>
    async (event: SenderEventLike, raw?: unknown): Promise<T> => {
      if (!(await deps.isOperator(event, workspaceOf(raw)))) throw new Error(NOT_OPERATOR);
      const root = await deps.root();
      try {
        return fn(root, raw);
      } catch (error) {
        // Plain refusals go back as they are; anything else without detail
        // (no paths outside the root, no stack).
        if (error instanceof LocalFsRefused) throw new Error(error.message);
        throw new Error("That file couldn't be read or written.");
      }
    };
  ipc.handle(
    "fos:local-fs:root",
    guarded((root) => ({ root, name: path.basename(root) || root })),
  );
  ipc.handle(
    "fos:local-fs:list",
    guarded((root, raw) => listDir(root, arg(raw, "path") ?? "")),
  );
  ipc.handle(
    "fos:local-fs:read",
    guarded((root, raw) => readText(root, arg(raw, "path"))),
  );
  ipc.handle(
    "fos:local-fs:write",
    guarded((root, raw) => writeText(root, arg(raw, "path"), arg(raw, "text"), arg(raw, "etag"))),
  );
}
