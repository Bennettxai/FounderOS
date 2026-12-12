import { useCallback, useEffect, useSyncExternalStore } from 'react';

/**
 * Form drafts behind the settings block's save bar. A draft lives here, not
 * in the tab, so switching tabs keeps it (the bar stays up) and Save still
 * knows how to save it. Each form registers its saver once at module load.
 */
type Draft = { initial: unknown; value: unknown };

const drafts = new Map<string, Draft>();
const savers = new Map<string, (value: never) => Promise<unknown>>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version++;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Register how draft `id` is saved (once, at module load). */
export function defineSaver<T>(id: string, save: (value: T) => Promise<unknown>): void {
  savers.set(id, save as (value: never) => Promise<unknown>);
}

export function isDirty(id: string): boolean {
  const d = drafts.get(id);
  return !!d && !same(d.initial, d.value);
}

export function anyDirty(): boolean {
  for (const id of drafts.keys()) if (isDirty(id)) return true;
  return false;
}

/** Save every dirty draft; on success its value becomes the new initial. */
export async function saveAll(): Promise<void> {
  for (const [id, d] of drafts) {
    if (same(d.initial, d.value)) continue;
    const save = savers.get(id);
    if (!save) throw new Error(`No saver for ${id}`);
    await save(d.value as never);
    drafts.set(id, { initial: d.value, value: d.value });
    emit();
  }
}

export function discardAll(): void {
  for (const [id, d] of drafts) drafts.set(id, { initial: d.initial, value: d.initial });
  emit();
}

/** Forget every draft (workspace switch, sign out, tests). */
export function resetDrafts(): void {
  drafts.clear();
  emit();
}

/** Re-render on any draft change. */
export function useDraftsVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => version);
}

/**
 * A form's draft. While it isn't dirty it follows `server` (a refetch updates
 * it); once edited it keeps the edit until saved or discarded.
 */
export function useDraft<T>(id: string, server: T | undefined): [T | undefined, (next: T) => void, boolean] {
  useDraftsVersion();
  const d = drafts.get(id);
  useEffect(() => {
    if (server === undefined) return;
    const cur = drafts.get(id);
    if (!cur || (same(cur.initial, cur.value) && !same(cur.initial, server))) {
      drafts.set(id, { initial: server, value: server });
      emit();
    }
  }, [id, server]);
  const set = useCallback(
    (next: T) => {
      const cur = drafts.get(id);
      drafts.set(id, { initial: cur ? cur.initial : next, value: next });
      emit();
    },
    [id],
  );
  const value = (d ? d.value : server) as T | undefined;
  return [value, set, isDirty(id)];
}
