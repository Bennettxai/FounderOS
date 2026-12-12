import { STORAGE_KEY, normalisePrefs, type AppearancePrefs, type GroundPref } from '@/lib/appearance-model';

/**
 * FounderOS appearance (SPEC §6.6). The ground is stored per user in BusinessOS
 * user settings as `white | grey | black | dots | system`; the library calls
 * `system` `auto`. The `fos-appearance` cookie mirrors the setting so the
 * pre-paint script in index.html can apply it before React loads.
 */
export const FOS_GROUNDS = ['white', 'grey', 'black', 'dots', 'system'] as const;
export type FosGround = (typeof FOS_GROUNDS)[number];

export const APPEARANCE_COOKIE = STORAGE_KEY;

export function toLibraryGround(ground: FosGround): GroundPref {
  return ground === 'system' ? 'auto' : ground;
}

export function toFosGround(ground: GroundPref): FosGround {
  return ground === 'auto' ? 'system' : ground;
}

/** A mirror value in either shape (`system` or `auto`) as library preferences, or null if unusable. */
export function parseMirror(raw: unknown): AppearancePrefs | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  return normalisePrefs({ ...o, ground: o.ground === 'system' ? 'auto' : o.ground });
}

export function readCookieMirror(cookie: string = document.cookie): AppearancePrefs | null {
  const m = cookie.match(new RegExp(`(?:^|; )${APPEARANCE_COOKIE}=([^;]*)`));
  if (!m?.[1]) return null;
  try {
    return parseMirror(JSON.parse(decodeURIComponent(m[1])));
  } catch {
    return null;
  }
}

/**
 * The pre-paint script reads the cookie first; the library's AppearanceProvider
 * reads localStorage first. Copy the cookie mirror into localStorage before React
 * mounts so both start from the same preferences and the first paint holds.
 */
export function syncAppearanceMirror(): void {
  const prefs = readCookieMirror();
  if (!prefs) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* storage unavailable: the provider falls back to the cookie */
  }
}
