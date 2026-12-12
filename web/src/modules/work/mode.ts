import { useSyncExternalStore } from 'react';

/**
 * Simple and Pro (C §3.11, C-61), per device: Simple is the Chat view with no
 * rail and no view switcher; Pro is everything. Kept in localStorage (read in
 * try and catch, default Pro) and shared through a tiny store, so the app
 * frame hides the rail on /work the moment Work switches to Simple. This file
 * imports nothing from the canvas, so the shell can read it.
 */
export type Mode = 'simple' | 'pro';
export const MODE_KEY = 'fos-work-mode';

const listeners = new Set<() => void>();

export function readMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'simple' ? 'simple' : 'pro';
  } catch {
    return 'pro';
  }
}

export function writeMode(m: Mode): void {
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    // Per device and best effort: private windows keep Pro.
  }
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The device's Work mode, live. */
export function useWorkMode(): Mode {
  return useSyncExternalStore(subscribe, readMode, () => 'pro');
}
