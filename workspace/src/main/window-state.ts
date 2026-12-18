/**
 * Remembers where the window was, so the app reopens the way it was left.
 * Pure: main.ts reads and writes the file and asks Electron for the displays.
 * A saved place is only used while enough of it is still on a display (a
 * second monitor may have been unplugged since); otherwise the default wins.
 */
import { z } from 'zod';

const Coord = z.number().int().min(-100_000).max(100_000);
const Extent = z.number().int().min(1).max(20_000);

const BoundsSchema = z.object({ x: Coord, y: Coord, width: Extent, height: Extent });
const SavedWindowSchema = z.object({ bounds: BoundsSchema, maximized: z.boolean().default(false) });

export type Bounds = z.infer<typeof BoundsSchema>;
export type SavedWindow = z.infer<typeof SavedWindowSchema>;

export function serializeWindow(saved: SavedWindow): string {
  return `${JSON.stringify(saved, null, 2)}\n`;
}

/** The saved window from the file's text, or null for anything unreadable. */
export function parseSavedWindow(raw: string): SavedWindow | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = SavedWindowSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

function overlap(a: Bounds, b: Bounds): { width: number; height: number } {
  return {
    width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
    height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  };
}

/** Enough of the window on screen to see it and grab its title bar. */
const MIN_VISIBLE = { width: 240, height: 120 };

/**
 * The bounds to reopen with, or null for the default placement. `displays`
 * are the work areas of the connected displays.
 */
export function restoreBounds(
  saved: SavedWindow | null,
  displays: readonly Bounds[],
  min: { width: number; height: number },
): Bounds | null {
  if (!saved) return null;
  const want = {
    ...saved.bounds,
    width: Math.max(saved.bounds.width, min.width),
    height: Math.max(saved.bounds.height, min.height),
  };
  // The display holding most of the window.
  let home: Bounds | null = null;
  let best = 0;
  for (const d of displays) {
    const o = overlap(want, d);
    if (o.width < MIN_VISIBLE.width || o.height < MIN_VISIBLE.height) continue;
    if (o.width * o.height > best) {
      best = o.width * o.height;
      home = d;
    }
  }
  if (!home) return null;
  if (want.width > home.width || want.height > home.height) {
    // Bigger than the display it is on: fill that display.
    const width = Math.min(want.width, home.width);
    const height = Math.min(want.height, home.height);
    return { x: home.x, y: home.y, width, height };
  }
  return want;
}
