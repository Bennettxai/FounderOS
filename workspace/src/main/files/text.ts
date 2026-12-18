/** Bytes to text, for the file viewer and the diffs: binary sniffing, size caps, line counts. Pure. */

/** git's own rule of thumb: a NUL in the first 8000 bytes means binary. */
export const BINARY_SNIFF_BYTES = 8000;

export function looksBinary(buf: Buffer): boolean {
  return buf.subarray(0, BINARY_SNIFF_BYTES).includes(0);
}

/** Lines as git counts them for an added file: a last line without a newline still counts. */
export function countLines(buf: Buffer): number {
  if (buf.length === 0) return 0;
  let lines = 0;
  for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) lines += 1;
  return buf[buf.length - 1] === 10 ? lines : lines + 1;
}

/** UTF-8 text of at most `cap` bytes. A cut never lands inside a character. */
export function decodeCapped(buf: Buffer, cap: number): { text: string; truncated: boolean } {
  if (buf.length <= cap) return { text: buf.toString('utf8'), truncated: false };
  let cut = cap;
  // A byte of the form 10xxxxxx continues a character that started earlier.
  while (cut > 0 && cap - cut < 3 && (buf[cut]! & 0xc0) === 0x80) cut -= 1;
  return { text: buf.subarray(0, cut).toString('utf8'), truncated: true };
}
