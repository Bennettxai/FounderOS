import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { CAPTURE_EVERY_MS, MIN_PX, asFrameRect, captureDue, isWindowId, liveBounds } from "./bounds";

const content = { width: 1440, height: 852 };
const rect = { x: 100.4, y: 80.6, w: 1024, h: 688 };

describe("liveBounds (C-52: live only when focused, at zoom 1, still)", () => {
  test("places the view on the frame's content rect, rounded", () => {
    assert.deepEqual(liveBounds({ rect, zoom: 1, focused: true, dragging: false }, content), { x: 100, y: 81, width: 1024, height: 688 });
  });
  test("hides it when unfocused, zoomed or dragging", () => {
    assert.equal(liveBounds({ rect, zoom: 1, focused: false, dragging: false }, content), null);
    assert.equal(liveBounds({ rect, zoom: 0.99, focused: true, dragging: false }, content), null);
    assert.equal(liveBounds({ rect, zoom: 1.25, focused: true, dragging: false }, content), null);
    assert.equal(liveBounds({ rect, zoom: 1, focused: true, dragging: true }, content), null);
    assert.equal(liveBounds({ rect: null, zoom: 1, focused: true, dragging: false }, content), null);
  });
  test("clips to the window and hides a sliver", () => {
    assert.deepEqual(liveBounds({ rect: { x: -50, y: 700, w: 500, h: 400 }, zoom: 1, focused: true, dragging: false }, content), { x: 0, y: 700, width: 450, height: 152 });
    assert.equal(liveBounds({ rect: { x: 1400, y: 0, w: 500, h: 400 }, zoom: 1, focused: true, dragging: false }, content), null);
    assert.equal(MIN_PX, 64);
  });
  test("refuses non-finite rects", () => {
    assert.equal(liveBounds({ rect: { x: NaN, y: 0, w: 1, h: 1 }, zoom: 1, focused: true, dragging: false }, content), null);
  });
});

describe("the page's payloads", () => {
  test("a window id is a UUID only", () => {
    assert.equal(isWindowId("01900000-0000-7000-8000-000000000001"), true);
    for (const v of ["../x", "", 1, null, "01900000-0000-7000-8000-00000000000"]) assert.equal(isWindowId(v), false);
  });
  test("a frame rect is four finite numbers with a size", () => {
    assert.deepEqual(asFrameRect({ x: 1, y: 2, w: 3, h: 4 }), { x: 1, y: 2, w: 3, h: 4 });
    for (const v of [null, {}, { x: 1, y: 2, w: 0, h: 4 }, { x: "1", y: 2, w: 3, h: 4 }, { x: Infinity, y: 2, w: 3, h: 4 }]) assert.equal(asFrameRect(v), null);
  });
  test("captures at most every 2 s", () => {
    assert.equal(captureDue(undefined, 0), true);
    assert.equal(captureDue(1000, 1000 + CAPTURE_EVERY_MS - 1), false);
    assert.equal(captureDue(1000, 1000 + CAPTURE_EVERY_MS), true);
  });
});
