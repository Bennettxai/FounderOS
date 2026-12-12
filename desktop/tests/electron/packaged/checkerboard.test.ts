// CR35's rule for the packaged CR31 comparison's checkerboard count.

import assert from "node:assert/strict";
import { test } from "node:test";
import { NEEDS_RECORD_ONLY, judgeCheckerboard } from "./checkerboard";

test("a needs_record-only frame is reported, not counted; needs_raster and a tile not ready are counted", () => {
  const v = judgeCheckerboard([
    { t: 1008, needsRecord: true, needsRaster: false, affectsSmoothness: false, tilesNotReady: 0 },
    { t: 1200, needsRecord: false, needsRaster: true, affectsSmoothness: false },
    { t: 1983, needsRecord: true, needsRaster: false, affectsSmoothness: false, tilesNotReady: 1 },
  ]);
  assert.equal(v.counted, 2);
  assert.deepEqual(v.excused, [{ t: 1008, reason: NEEDS_RECORD_ONLY }]);
});

test("a frame that hurts smoothness counts even when only needs_record is set", () => {
  assert.equal(judgeCheckerboard([{ t: 0, needsRecord: true, needsRaster: false, affectsSmoothness: true }]).counted, 1);
});

test("missing content with neither flag counts", () => {
  assert.equal(judgeCheckerboard([{ t: 0, needsRecord: false, needsRaster: false, affectsSmoothness: false }]).counted, 1);
});

test("needs_record with no tile readiness traced is judged by the smoothness flag and needs_raster", () => {
  const v = judgeCheckerboard([{ t: 5, needsRecord: true, needsRaster: false, affectsSmoothness: false }]);
  assert.equal(v.counted, 0);
  assert.equal(v.excused.length, 1);
});
