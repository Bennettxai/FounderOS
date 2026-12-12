'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import {
  DEFAULT_PREFS,
  STORAGE_KEY,
  appearanceScript,
  htmlAttributes,
  normalisePrefs,
  resolve,
  type Accent,
  type AppearancePrefs,
  type AppearanceResolved,
  type GroundPref,
  type Pref,
  type SystemSignals,
} from '@/lib/appearance-model';

type AppearanceContextValue = {
  prefs: AppearancePrefs;
  resolved: AppearanceResolved;
  setGround: (g: GroundPref) => void;
  setAccent: (a: Accent) => void;
  setTransparency: (t: Pref) => void;
  setMotion: (m: Pref) => void;
  setPrefs: (p: Partial<AppearancePrefs>) => void;
};

const AppearanceContext = React.createContext<AppearanceContextValue | null>(null);

const MQ = {
  light: '(prefers-color-scheme: light)',
  transparency: '(prefers-reduced-transparency: reduce)',
  motion: '(prefers-reduced-motion: reduce)',
} as const;

function readSystem(): SystemSignals {
  if (typeof window === 'undefined' || !window.matchMedia) {
    return { prefersLight: false, reducedTransparency: false, reducedMotion: false };
  }
  return {
    prefersLight: matchMedia(MQ.light).matches,
    reducedTransparency: matchMedia(MQ.transparency).matches,
    reducedMotion: matchMedia(MQ.motion).matches,
  };
}

function readStored(defaults: AppearancePrefs): AppearancePrefs {
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalisePrefs(JSON.parse(raw), defaults);
  } catch {
    /* storage unavailable */
  }
  const c = document.cookie.match(new RegExp(`(?:^|; )${STORAGE_KEY}=([^;]*)`));
  if (c) {
    try {
      return normalisePrefs(JSON.parse(decodeURIComponent(c[1])), defaults);
    } catch {
      /* bad cookie */
    }
  }
  return defaults;
}

function persist(p: AppearancePrefs) {
  const json = JSON.stringify(p);
  try {
    localStorage.setItem(STORAGE_KEY, json);
  } catch {
    /* storage unavailable */
  }
  try {
    document.cookie = `${STORAGE_KEY}=${encodeURIComponent(json)}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    /* cookies unavailable (file:// in Electron) */
  }
}

/** A CSS time as milliseconds: '.5s' and '500ms' are both 500 (a minifier may rewrite either way). */
export function cssTimeMs(value: string, fallback: number): number {
  const m = value.trim().match(/^(-?\d*\.?\d+)(ms|s)$/i);
  if (!m) return fallback;
  const n = parseFloat(m[1]);
  return m[2].toLowerCase() === 's' ? n * 1000 : n;
}

let shiftTimer: number | undefined;

/** Write the resolved appearance to <html>. Nothing happens, and no Ground Shift starts, when it is already there. */
function apply(r: AppearanceResolved, shift: boolean) {
  const h = document.documentElement;
  const attrs = Object.entries(htmlAttributes(r));
  const dark = r.mode === 'dark';
  if (attrs.every(([k, v]) => h.getAttribute(k) === v) && h.classList.contains('dark') === dark) return;
  if (shift) h.setAttribute('data-ground-shift', '');
  for (const [k, v] of attrs) h.setAttribute(k, v);
  h.classList.toggle('dark', dark);
  if (shift) {
    window.clearTimeout(shiftTimer);
    const ms = cssTimeMs(getComputedStyle(h).getPropertyValue('--dur-ground'), 500);
    shiftTimer = window.setTimeout(() => h.removeAttribute('data-ground-shift'), ms + 50);
  }
}

const samePrefs = (a: AppearancePrefs, b: AppearancePrefs) => (Object.keys(a) as (keyof AppearancePrefs)[]).every((k) => a[k] === b[k]) && Object.keys(a).length === Object.keys(b).length;

export type AppearanceProviderProps = {
  children: React.ReactNode;
  /** Defaults when nothing is stored. */
  defaults?: Partial<AppearancePrefs>;
};

/** Holds the ground, accent, transparency and motion preferences and keeps <html> in sync. */
export function AppearanceProvider({ children, defaults }: AppearanceProviderProps) {
  const base = React.useMemo(() => normalisePrefs(defaults ?? {}, DEFAULT_PREFS), [defaults]);
  const [prefs, setPrefsState] = React.useState<AppearancePrefs>(base);
  const [system, setSystem] = React.useState<SystemSignals>({ prefersLight: false, reducedTransparency: false, reducedMotion: false });
  // False until the stored prefs and the OS signals are read. Until then the
  // state holds bare defaults, and writing them to <html> would undo the
  // pre-paint script for a frame (a flash, then a Ground Shift back).
  const [ready, setReady] = React.useState(false);
  const applied = React.useRef(false);

  // read what the pre-paint script already applied
  React.useEffect(() => {
    const stored = readStored(base);
    setPrefsState((prev) => (samePrefs(prev, stored) ? prev : stored));
    setSystem(readSystem());
    setReady(true);
    if (!window.matchMedia) return;
    const lists = Object.values(MQ).map((q) => matchMedia(q));
    const onChange = () => setSystem(readSystem());
    lists.forEach((l) => l.addEventListener('change', onChange));
    return () => lists.forEach((l) => l.removeEventListener('change', onChange));
  }, [base]);

  const resolved = React.useMemo(() => resolve(prefs, system), [prefs, system]);

  React.useEffect(() => {
    if (!ready) return;
    // the first write matches the pre-paint script, so it never shifts
    apply(resolved, applied.current);
    applied.current = true;
  }, [resolved, ready]);

  const setPrefs = React.useCallback((p: Partial<AppearancePrefs>) => {
    setPrefsState((prev) => {
      const next = normalisePrefs({ ...prev, ...p }, prev);
      // the same values keep the same object, so nothing that depends on it re-runs
      if (samePrefs(prev, next)) return prev;
      persist(next);
      return next;
    });
  }, []);

  const value = React.useMemo<AppearanceContextValue>(
    () => ({
      prefs,
      resolved,
      setPrefs,
      setGround: (ground) => setPrefs({ ground }),
      setAccent: (accent) => setPrefs({ accent }),
      setTransparency: (transparency) => setPrefs({ transparency }),
      setMotion: (motion) => setPrefs({ motion }),
    }),
    [prefs, resolved, setPrefs],
  );

  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

/** Read and change the appearance. Must be inside AppearanceProvider. */
export function useAppearance(): AppearanceContextValue {
  const ctx = React.useContext(AppearanceContext);
  if (!ctx) throw new Error('useAppearance must be used inside <AppearanceProvider>');
  return ctx;
}

/** The pre-paint script as an element. Render it first in <head>. */
export function AppearanceScript({ defaults }: { defaults?: Partial<AppearancePrefs> }) {
  const html = appearanceScript(normalisePrefs(defaults ?? {}, DEFAULT_PREFS));
  return <script id="fos-appearance" dangerouslySetInnerHTML={{ __html: html }} />;
}
