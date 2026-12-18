/**
 * What a diff pane and a file pane draw for each answer main can give:
 * the content, or a plain statement of why there is none (binary, cut,
 * refused, failed). Pure, so every state and its wording is pinned by tests.
 */
import type { ChangeStatus, FileReadResult, GitDiffResult } from '../../../shared/workspace-data';

export type DiffView =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'binary'; status: ChangeStatus }
  /** The file changed but its text did not (a mode change, an empty file). */
  | { kind: 'same'; status: ChangeStatus }
  | {
      kind: 'diff';
      /**
       * `sides`: both whole files, so unchanged lines can be opened up.
       * `patch`: main cut something at its cap; the patch is what is left.
       */
      source: 'sides' | 'patch';
      status: ChangeStatus;
      path: string;
      oldPath: string | null;
      oldText: string;
      newText: string;
      patch: string;
      truncated: boolean;
    };

export function diffView(result: GitDiffResult | null, error: string | null): DiffView {
  if (!result) return error ? { kind: 'error', message: error } : { kind: 'loading' };
  if (!result.ok) return { kind: 'error', message: result.error };
  if (result.binary) return { kind: 'binary', status: result.status };
  if (result.patch === '' && result.oldText === result.newText) return { kind: 'same', status: result.status };
  return {
    kind: 'diff',
    source: result.truncated ? 'patch' : 'sides',
    status: result.status,
    path: result.path,
    oldPath: result.oldPath,
    oldText: result.oldText,
    newText: result.newText,
    patch: result.patch,
    truncated: result.truncated,
  };
}

/** The most lines a file pane draws: every line is a row in the page, none are recycled. */
export const FILE_VIEW_LINE_CAP = 5000;

export type FileView =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'binary'; size: number }
  | { kind: 'empty' }
  | {
      kind: 'text';
      path: string;
      /** What is drawn: the file, or its beginning. */
      text: string;
      /** Lines drawn. */
      lines: number;
      /** The whole file's size in bytes. */
      size: number;
      /** Set when what is drawn is not the whole file. */
      notice: string | null;
    };

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Lines as an editor numbers them: a final newline ends the last line, it does not start another. */
export function lineStats(text: string): number {
  if (text === '') return 0;
  let lines = 1;
  for (let i = 0; i < text.length - 1; i++) if (text.charCodeAt(i) === 10) lines++;
  return lines;
}

const count = (n: number): string => n.toLocaleString('en-US');

export function fileView(result: FileReadResult | null, error: string | null): FileView {
  if (!result) return error ? { kind: 'error', message: error } : { kind: 'loading' };
  if (!result.ok) return { kind: 'error', message: result.error };
  if (result.binary) return { kind: 'binary', size: result.size };
  if (result.text === '' && !result.truncated) return { kind: 'empty' };

  const all = lineStats(result.text);
  if (all > FILE_VIEW_LINE_CAP) {
    const text = result.text.split('\n').slice(0, FILE_VIEW_LINE_CAP).join('\n');
    const total = result.truncated ? `more than ${count(all)}` : count(all);
    return {
      kind: 'text',
      path: result.path,
      text,
      lines: FILE_VIEW_LINE_CAP,
      size: result.size,
      notice: `Too long to show in full: the first ${count(FILE_VIEW_LINE_CAP)} of ${total} lines.`,
    };
  }
  return {
    kind: 'text',
    path: result.path,
    text: result.text,
    lines: all,
    size: result.size,
    notice: result.truncated ? `This file is ${formatBytes(result.size)}. Showing its first ${formatBytes(new TextEncoder().encode(result.text).length)}.` : null,
  };
}
