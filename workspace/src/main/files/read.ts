/**
 * Read one file of a workspace as text, for a viewer. At most 512 KB is read
 * (a bigger file comes back cut, marked `truncated`), a binary file is flagged
 * and its bytes are not sent, and the path goes through the containment rule
 * in workspaces/roots.ts: a link that leaves the root is never followed.
 */
import { constants, promises as fs } from 'node:fs';
import type { FileReadResult } from '../../shared/workspace-data';
import { resolveInside } from '../workspaces/roots';
import { decodeCapped, looksBinary } from './text';

export const FILE_READ_CAP = 512 * 1024;

export type Head = { ok: true; buf: Buffer; size: number } | { ok: false; error: string };

/**
 * The first `max` bytes of a regular file, and its full size. `abs` must
 * already be resolved: the open refuses a link (O_NOFOLLOW), and anything
 * that is not a regular file (a folder, a FIFO, a device) is refused without
 * being read (O_NONBLOCK keeps a FIFO from hanging the open).
 */
export async function readHead(abs: string, max: number): Promise<Head> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (stat.isDirectory()) return { ok: false, error: 'That is a folder, not a file.' };
    if (!stat.isFile()) return { ok: false, error: 'That is not a regular file.' };
    const want = Math.min(max, stat.size);
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await handle.read(buf, got, want - got, got);
      if (bytesRead === 0) break; // the file shrank while it was read
      got += bytesRead;
    }
    return { ok: true, buf: buf.subarray(0, got), size: stat.size };
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, error: 'That file is not there.' };
    if (code === 'ELOOP') return { ok: false, error: 'That is a link, not a file.' };
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, error: 'That file cannot be read (permission denied).' };
    return { ok: false, error: `That file cannot be read (${code ?? (err as Error).message}).` };
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function readFileText(realRoot: string, rel: unknown, cap = FILE_READ_CAP): Promise<FileReadResult> {
  const where = await resolveInside(realRoot, rel, 'follow');
  if (!where.ok) return where;
  if (where.rel === '') return { ok: false, error: 'That is a folder, not a file.' };
  if (!where.exists) return { ok: false, error: 'That file is not there.' };
  const head = await readHead(where.abs, cap + 1);
  if (!head.ok) return head;
  if (looksBinary(head.buf)) {
    return { ok: true, path: where.rel, text: '', size: head.size, binary: true, truncated: false };
  }
  const { text, truncated } = decodeCapped(head.buf, cap);
  return { ok: true, path: where.rel, text, size: head.size, binary: false, truncated };
}
