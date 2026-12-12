import * as React from 'react';
import { refMarkdown } from './prose';

/**
 * Chips in a thread's composer (M02 §3.8, the @ picker): a module inserts a
 * ref, the composer shows it as a removable chip inside the input (Backspace
 * at the start of the text removes the last chip whole), and the send puts
 * each chip in the message as its `fos-ref` link, ahead of the text.
 *
 *   insertComposerRef(threadId, { kind: 'edit', id, label: 'Austin reel' })
 */
export type ComposerRef = { kind: string; id: string; label: string; version?: number | null };

const chips = new Map<string, ComposerRef[]>();
const listeners = new Set<() => void>();
const EMPTY: ComposerRef[] = [];
const notify = () => listeners.forEach((l) => l());
const same = (a: ComposerRef, b: ComposerRef) => a.kind === b.kind && a.id === b.id && (a.version ?? null) === (b.version ?? null);

/** Add a chip to the thread's composer (a ref already there is not added twice). */
export function insertComposerRef(threadId: string, ref: ComposerRef) {
  const list = chips.get(threadId) ?? EMPTY;
  if (list.some((x) => same(x, ref))) return;
  chips.set(threadId, [...list, ref]);
  notify();
}

export function removeComposerRef(threadId: string, index: number) {
  const list = chips.get(threadId) ?? EMPTY;
  if (index < 0 || index >= list.length) return;
  chips.set(threadId, list.filter((_, i) => i !== index));
  notify();
}

/** The chips as the message's prefix, and the composer cleared of them. */
export function takeComposerRefs(threadId: string): string {
  const list = chips.get(threadId) ?? EMPTY;
  if (!list.length) return '';
  chips.delete(threadId);
  notify();
  return list.map((r) => refMarkdown(r)).join(' ');
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useComposerRefs(threadId: string): ComposerRef[] {
  return React.useSyncExternalStore(
    subscribe,
    () => chips.get(threadId) ?? EMPTY,
    () => EMPTY,
  );
}
