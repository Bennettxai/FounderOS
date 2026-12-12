import assert from "node:assert/strict";
import test from "node:test";
import { trafficLights } from "./window-chrome";

// W02-08: the lights' centre on the 56 px top bar's centre line, at each zoom step.

test("zoom 1, 1.1, 1.25 and 1.5 give y 21, 24, 28 and 35, x 18", () => {
  assert.deepEqual([1, 1.1, 1.25, 1.5].map((z) => trafficLights(z)), [
    { x: 18, y: 21 },
    { x: 18, y: 24 },
    { x: 18, y: 28 },
    { x: 18, y: 35 },
  ]);
});

test("a 16 px button height gives y 20 at zoom 1", () => {
  assert.deepEqual(trafficLights(1, 16), { x: 18, y: 20 });
});
