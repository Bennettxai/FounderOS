import { describe, expect, it } from "vitest";
import { baselineConfidence, isBreakout } from "@/modules/lab/measure/breakout";
import { isDualHigh, nicheBaseline, quadrantOf } from "@/modules/lab/measure/dualhigh";

describe("breakout rule (M03 §6.4 M1, GladOS AC-04-9, AC-04-13)", () => {
  it("ratio 3.4 with z 1.35 is not a breakout", () => {
    expect(isBreakout({ ratio: 3.4, z: 1.35, confidence: "ok", judgedAgeH: 24 })).toBe(false);
  });
  it("ratio 4.4, z 3.8, n 8 with a prior, at 24 h is", () => {
    expect(isBreakout({ ratio: 4.4, z: 3.8, confidence: baselineConfidence(8, true), judgedAgeH: 24 })).toBe(true);
  });
  it("the same at 6 h is not", () => {
    expect(isBreakout({ ratio: 4.4, z: 3.8, confidence: "ok", judgedAgeH: 6 })).toBe(false);
  });
  it("the same with n 8 and no prior (confidence low) is not", () => {
    expect(baselineConfidence(8, false)).toBe("low");
    expect(isBreakout({ ratio: 4.4, z: 3.8, confidence: baselineConfidence(8, false), judgedAgeH: 24 })).toBe(false);
  });
  it("confidence: high n >= 30, ok n >= 10", () => {
    expect(baselineConfidence(30, false)).toBe("high");
    expect(baselineConfidence(10, false)).toBe("ok");
    expect(baselineConfidence(4, true)).toBe("low");
  });
  it("Dual-High needs both ratios at 3 and a niche of 20", () => {
    expect(isDualHigh(4.4, 3.1)).toBe(true);
    expect(isDualHigh(4.4, 2.9)).toBe(false);
    expect(nicheBaseline(Array(19).fill(1000))).toBeNull();
    expect(nicheBaseline(Array(20).fill(1000))).toEqual({ median: 1000, n: 20 });
  });
  it("quadrants split at the niche medians", () => {
    const split = { depth: 0.05, ratio: 1 };
    expect(quadrantOf(0.08, 2, split)).toBe("ideal");
    expect(quadrantOf(0.08, 0.5, split)).toBe("loyal");
    expect(quadrantOf(0.01, 2, split)).toBe("clickbait");
    expect(quadrantOf(0.01, 0.5, split)).toBe("dud");
    expect(quadrantOf(0.01, 0.5, null)).toBeNull();
  });
});
