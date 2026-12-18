import type { ClipboardEvent, DragEvent } from 'react';
import type { Terminal } from '@xterm/xterm';
import type { PtyCreate } from '../../shared/ipc-schemas';
import { isMedia } from '../../shared/terminal-media';

type MediaTarget = Pick<PtyCreate, 'cwd' | 'attach' | 'machineKey'>;

export function localMediaTarget({ cwd, attach, machineKey }: MediaTarget) {
  return !machineKey && !attach?.hostId && (typeof cwd === 'string' || 'root' in cwd);
}

/** A file can finish staging after Enter, an edit, or a trip to another pane. */
export async function mediaAtPrompt(term: Pick<Terminal, 'textarea' | 'onData'>, pending: Promise<string>) {
  const input = term.textarea;
  const guard = new AbortController();
  const cancel = () => guard.abort();
  const sub = term.onData(cancel);
  input?.addEventListener('blur', cancel, { signal: guard.signal });
  input?.addEventListener('keydown', cancel, { capture: true, signal: guard.signal });
  try {
    const text = await pending;
    if (!guard.signal.aborted) return text;
  } finally {
    sub.dispose();
    guard.abort();
  }
}

export async function mediaInput(target: MediaTarget, files: File[], pathFor: (file: File) => Promise<string>) {
  if (!localMediaTarget(target)) throw new Error('Attach photos or videos in a local Mac terminal.');
  if (!files.length || files.length > 32) throw new Error('Choose up to 32 photos or videos at a time.');
  if (!files.every(isMedia)) throw new Error('Choose only photos or videos.');
  const paths: string[] = [];
  for (const file of files) {
    const path = await pathFor(file);
    // Even inside shell quotes, terminal control characters can submit or edit the prompt.
    if (!path.startsWith('/') || path.length > 4096 || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(path)) {
      throw new Error('Choose a local file with no control characters in its path.');
    }
    paths.push("'" + path.replaceAll("'", "'\\''") + "'");
  }
  return ' ' + paths.join(' ') + ' ';
}

export function mediaEvents(insert: (files: File[]) => void) {
  return {
    onPasteCapture(e: ClipboardEvent) {
      if (!e.clipboardData?.files.length) return;
      e.preventDefault();
      e.stopPropagation(); // xterm would also paste the text representation.
      insert(Array.from(e.clipboardData.files));
    },
    onDragOverCapture(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDropCapture(e: DragEvent) {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      insert(Array.from(e.dataTransfer.files));
    },
  };
}
