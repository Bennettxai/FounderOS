// CR35: which checkerboarded frames the packaged CR31 comparison counts
// against perf-gl's checkerboard budget. FounderOS-added in an upstream area
// (docs/founderos/CHANGES.md).
//
// A frame counts when Chromium's frame reporter marks it as hurting
// smoothness, when it is flagged `needs_raster` (a visible tile that is
// recorded but not ready), when a cc debug trace shows a visible tile not
// ready in it (`tilesNotReady`, only when that category was traced), or when
// it is missing content for any other reason. A frame flagged only
// `needs_record`, smoothness unaffected and no tile shown not ready, is
// reported with that reason and not counted.
//
// The packaged run doesn't trace the cc debug category (about 20 MB a pass,
// and it moves the frames it measures), so there it judges by the smoothness
// flag and `needs_raster`.

/** One checkerboarded frame, as web's trace summary (tests/visual/probes/trace.ts) reports it. */
export type CheckerFrame = { t: number; needsRecord: boolean; needsRaster: boolean; affectsSmoothness: boolean; tilesNotReady?: number };

export type CheckerVerdict = {
  /** The frames counted against the budget. */
  counted: number;
  /** The frames reported and not counted, each with its time and why. */
  excused: { t: number; reason: string }[];
};

export const NEEDS_RECORD_ONLY = "needs_record only, smoothness unaffected, no visible tile shown not ready (CR35)";

export function judgeCheckerboard(frames: CheckerFrame[]): CheckerVerdict {
  let counted = 0;
  const excused: CheckerVerdict["excused"] = [];
  for (const f of frames) {
    const recordOnly = f.needsRecord && !f.needsRaster && !f.affectsSmoothness && !((f.tilesNotReady ?? 0) > 0);
    if (recordOnly) excused.push({ t: f.t, reason: NEEDS_RECORD_ONLY });
    else counted += 1;
  }
  return { counted, excused };
}
