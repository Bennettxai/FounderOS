// The window's background colour follows the ground (W02-18, research 05
// cause 3). macOS shows BrowserWindow.backgroundColor before the first frame
// and in any strip a late frame leaves unpainted during a live resize; the
// old fixed #0a0a0a matched no ground, so white mode flashed near-black.
//
// The page (web/src/app/shell/window-background.ts) sends the computed --g-bg
// on every ground change through window.fos.setWindowBackground. Main accepts
// only #rrggbb, applies it, and keeps the last one in <userData>/window.json
// (mode 0600, written at most every 500 ms) for the next launch. With nothing
// stored, the window follows macOS: grey when dark, white when light, the
// same rule as index.html's pre-paint script for the `auto` ground.
//
// No electron import, so window-background.test.ts runs under plain Node.

import fs from "node:fs";
import path from "node:path";

// --g-bg on the grey and white grounds (web/src/styles/glass-base.css;
// window-background.test.ts reads that file, so these can't drift).
export const GROUND_BG = { grey: "#18191d", white: "#e8e8eb" } as const;

const HEX = /^#[0-9a-f]{6}$/;

/** A colour main will apply: exactly #rrggbb, lower case. */
export function isWindowColour(value: unknown): value is string {
  return typeof value === "string" && value.length === 7 && HEX.test(value);
}

/** The creation colour with nothing stored: the OS appearance's ground. */
export function defaultWindowBackground(dark: boolean): string {
  return dark ? GROUND_BG.grey : GROUND_BG.white;
}

export const WINDOW_STATE_FILE = "window.json";

export function windowStatePath(userData: string): string {
  return path.join(userData, WINDOW_STATE_FILE);
}

/** The stored colour, or undefined when there is none (or it isn't valid). */
export function readStoredBackground(userData: string): string | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(windowStatePath(userData), "utf8")) as { backgroundColor?: unknown };
    return isWindowColour(parsed?.backgroundColor) ? parsed.backgroundColor : undefined;
  } catch {
    return undefined;
  }
}

/** Write the colour at 0600 (atomically: a temp file renamed over it). */
export function writeStoredBackground(userData: string, colour: string): void {
  if (!isWindowColour(colour)) throw new Error("not a #rrggbb colour");
  fs.mkdirSync(userData, { recursive: true });
  const file = windowStatePath(userData);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ backgroundColor: colour })}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

/** The colour to create the window with. */
export function creationBackground(userData: string, dark: boolean): string {
  return readStoredBackground(userData) ?? defaultWindowBackground(dark);
}

export interface BackgroundTarget {
  setBackgroundColor(colour: string): void;
  isDestroyed(): boolean;
}

/**
 * The handler behind shell:set-window-background: validates, applies at
 * once, and stores at most every `debounceMs`. Returns the applied colour, or
 * throws on anything that isn't #rrggbb.
 */
export function createBackgroundSetter(opts: {
  window: () => BackgroundTarget | null;
  userData: string;
  debounceMs?: number;
  write?: (userData: string, colour: string) => void;
}): { set(colour: unknown): string; flush(): void } {
  const write = opts.write ?? writeStoredBackground;
  let pending: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (pending === null) return;
    const colour = pending;
    pending = null;
    try {
      write(opts.userData, colour);
    } catch (error) {
      console.warn("[window] could not store the background colour", error);
    }
  };
  return {
    set(colour) {
      if (typeof colour === "string") colour = colour.trim().toLowerCase();
      if (!isWindowColour(colour)) throw new Error("Refused: the window background must be #rrggbb.");
      const win = opts.window();
      if (win && !win.isDestroyed()) win.setBackgroundColor(colour);
      pending = colour;
      if (!timer) timer = setTimeout(flush, opts.debounceMs ?? 500);
      return colour;
    },
    flush,
  };
}
