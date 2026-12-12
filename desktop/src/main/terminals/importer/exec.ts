// The importer's one process: the Paradev CLI (T §3.12, Q-T-14). Argv only,
// no shell, an env of HOME and a fixed PATH, a timeout, stderr dropped; only
// stdout is kept, and it goes through the picker.

import { execFile } from "node:child_process";
import type { ExecResult } from "./preview";

export function execMinimal(home: string) {
  return (bin: string, args: string[], timeoutMs: number): Promise<ExecResult> =>
    new Promise((resolve) => {
      execFile(bin, args, { env: { HOME: home, PATH: "/usr/bin:/bin" }, timeout: timeoutMs, encoding: "buffer", maxBuffer: 32 << 20, windowsHide: true }, (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code as number) : 1) : 0;
        resolve({ code, stdout: new Uint8Array(stdout ?? Buffer.alloc(0)) });
      });
    });
}
