// The Terminals page's ConfigReader: it reads a repo's config files from
// disk, and refuses any file whose realpath isn't exactly that config file
// inside the repo's realpath. So `.paradev/config.json` that is a symlink to
// `.env` (or anywhere else) is refused before it is opened, and nothing
// outside the CONFIG_FILES list is ever asked for. When S's read guard is
// wired, its never-read check runs too. The importer never uses this file:
// it reads through S's guard (T §3.12).

import fs from "node:fs";
import path from "node:path";
import { CONFIG_FILES, ConfigRefused, type ConfigReader } from "./resolve";

export const MAX_CONFIG_BYTES = 256 << 10;

export function fsConfigReader(repo: string, opts: { isNeverRead?: (realPath: string) => boolean } = {}): ConfigReader {
  let root: string;
  try {
    root = fs.realpathSync(repo);
  } catch {
    return { read: () => null };
  }
  return {
    read(rel: string): string | null {
      if (!(CONFIG_FILES as readonly string[]).includes(rel)) throw new ConfigRefused("not_config");
      const p = path.join(root, rel);
      let real: string;
      try {
        real = fs.realpathSync(p);
      } catch {
        return null; // absent (or a dangling link)
      }
      const relReal = path.relative(root, real);
      if (relReal.startsWith("..") || path.isAbsolute(relReal)) throw new ConfigRefused("outside_repo");
      if (relReal.split(path.sep).join("/") !== rel) throw new ConfigRefused("not_config");
      if (opts.isNeverRead?.(real)) throw new ConfigRefused("never_read");
      const st = fs.statSync(real);
      if (!st.isFile()) return null;
      if (st.size > MAX_CONFIG_BYTES) throw new ConfigRefused("too_large");
      const fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const buf = Buffer.alloc(st.size);
        fs.readSync(fd, buf, 0, st.size, 0);
        return buf.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    },
  };
}
