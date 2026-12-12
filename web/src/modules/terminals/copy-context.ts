/**
 * Copy context (T-20, T §3.5): the last 200 lines of the screen, plus the
 * folder name and branch, to the clipboard. It sends nothing anywhere: no
 * request, no IPC, only navigator.clipboard.
 */

export const CONTEXT_LINES = 200;

export type BufferLike = {
  length: number;
  getLine(i: number): { translateToString(trimRight?: boolean): string } | undefined;
};

/** The text that goes to the clipboard. */
export function contextText(buffer: BufferLike, where: { folder: string | null; branch: string | null }): string {
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? '');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const tail = lines.slice(-CONTEXT_LINES);
  const head = [`Folder: ${where.folder ?? 'unknown'}`, `Branch: ${where.branch ?? 'none'}`, ''];
  return [...head, ...tail].join('\n');
}

export async function copyContext(buffer: BufferLike, where: { folder: string | null; branch: string | null }): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(contextText(buffer, where));
    return true;
  } catch {
    return false;
  }
}
