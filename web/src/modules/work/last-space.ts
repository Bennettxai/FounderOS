import { getWorkspaceId } from '@/api/workspace';

/**
 * The space last opened on this device, per workspace (C-70): /work opens it
 * again while it still exists, else the member's default space. Best effort:
 * storage may be unavailable (a private window), and then /work is the
 * default space.
 */
const key = () => `fos-work-last-space:${getWorkspaceId() ?? ''}`;

export function readLastSpace(): string | null {
  try {
    return localStorage.getItem(key());
  } catch {
    return null;
  }
}

export function writeLastSpace(id: string): void {
  try {
    localStorage.setItem(key(), id);
  } catch {
    // Not remembered: /work opens the default space.
  }
}

export function forgetLastSpace(id: string): void {
  try {
    if (localStorage.getItem(key()) === id) localStorage.removeItem(key());
  } catch {
    // Nothing stored.
  }
}
