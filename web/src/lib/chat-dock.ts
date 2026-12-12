import { useSyncExternalStore } from 'react';

/**
 * The chat dock's open state (SPEC §7.5). `Cmd J` and the top bar button
 * toggle it. The frame renders the library `dock` with an honest empty state
 * until M05 builds the chat; M05 reads and sets the same state.
 */
let open = false;
const listeners = new Set<() => void>();

export function isChatDockOpen(): boolean {
  return open;
}

export function setChatDockOpen(next: boolean): void {
  if (next === open) return;
  open = next;
  listeners.forEach((l) => l());
}

export function toggleChatDock(): void {
  setChatDockOpen(!open);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useChatDock(): { open: boolean; setOpen: (open: boolean) => void; toggle: () => void } {
  const value = useSyncExternalStore(subscribe, isChatDockOpen, () => false);
  return { open: value, setOpen: setChatDockOpen, toggle: toggleChatDock };
}
