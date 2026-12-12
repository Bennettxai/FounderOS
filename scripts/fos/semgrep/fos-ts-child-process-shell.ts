import { exec, spawn, execFile } from "node:child_process";

export function probe(bin: string, args: string[]) {
  // ruleid: fos-ts-child-process-shell
  exec(`command -v ${bin}`);
  // ruleid: fos-ts-child-process-shell
  spawn(bin, args, { shell: true, stdio: "inherit" });
  // ok: fos-ts-child-process-shell
  execFile("/usr/bin/which", [bin]);
  // ok: fos-ts-child-process-shell
  spawn(bin, args, { shell: false });
  // ok: fos-ts-child-process-shell
  exec("uname -a");
}
