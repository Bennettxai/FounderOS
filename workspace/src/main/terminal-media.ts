import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Derive the suffix from the media itself. The page never supplies a destination.
function extension(bytes: Uint8Array): string {
  const header = Buffer.from(bytes.subarray(0, 16)).toString('latin1');
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (header.startsWith('\xff\xd8\xff')) return 'jpg';
  if (/^GIF8[79]a/.test(header)) return 'gif';
  if (header.startsWith('RIFF') && header.startsWith('WEBP', 8)) return 'webp';
  if (header.startsWith('\x1a\x45\xdf\xa3')) return 'webm';
  if (header.startsWith('ftyp', 4)) {
    const brand = header.slice(8, 12);
    if (brand === 'qt  ') return 'mov';
    if (brand === 'avif') return 'avif';
    if (brand === 'heic' || brand === 'mif1') return 'heic';
    return 'mp4';
  }
  throw new Error('Unsupported paste. Choose a photo or video from disk.');
}

/** Clipboard media without an existing file lives in a private folder until quit. */
export function createTerminalMedia() {
  let directory: Promise<string> | undefined;
  return {
    async save(bytes: Uint8Array) {
      const ext = extension(bytes);
      directory ??= mkdtemp(join(tmpdir(), 'founderos-terminal-'));
      const path = join(await directory, randomUUID() + '.' + ext);
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
      return path;
    },
    async cleanup() {
      if (directory) await rm(await directory, { recursive: true, force: true });
    },
  };
}
