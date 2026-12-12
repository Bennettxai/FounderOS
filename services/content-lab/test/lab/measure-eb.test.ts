import { describe, expect, it } from "vitest";
import { ebBaseline, fitEb, givenFit, judge } from "@/modules/lab/measure/eb";
import { isBreakout, baselineConfidence } from "@/modules/lab/measure/breakout";
import { volatilityClass, volatilityBand } from "@/modules/lab/measure/volatility";

const fit = givenFit({ alpha: 1.2, beta: 0.65, S2: 0.06, tau2: 0.04, cells: 8 });
const ys = (views: number[]) => views.map((v) => Math.log10(v));

describe("Empirical-Bayes baseline (M03 §6.4 M1, GladOS 04 §3.4)", () => {
  it("example 1: a steady creator, 4.44x, 3.39x to 5.82x, z 3.76, a breakout", () => {
    const eb = ebBaseline(ys([12_000, 15_000, 9_000, 20_000, 11_000, 14_000, 30_000, 13_000]), fit, Math.log10(40_000));
    expect(eb).not.toBeNull();
    expect(eb!.m).toBeCloseTo(4.13, 3);
    expect(eb!.s).toBeCloseTo(0.1034, 3);
    expect(eb!.sTilde).toBeCloseTo(0.1722, 3);
    expect(eb!.se2).toBeCloseTo(0.00582, 4);
    expect(eb!.prior).toBeCloseTo(4.1913, 3);
    expect(eb!.B).toBeCloseTo(0.1271, 3);
    expect(eb!.b).toBeCloseTo(4.1378, 3);
    expect(eb!.V).toBeCloseTo(0.00508, 4);
    const j = judge(Math.log10(61_000), eb!);
    expect(j.ratio).toBeCloseTo(4.44, 2);
    expect(j.lo).toBeCloseTo(3.39, 2);
    expect(j.hi).toBeCloseTo(5.82, 2);
    expect(j.z).toBeCloseTo(3.76, 2);
    expect(isBreakout({ ratio: j.ratio, z: j.z, confidence: baselineConfidence(eb!.n, eb!.hasPrior), judgedAgeH: 24 })).toBe(true);
    expect(volatilityClass(eb!.sTilde)).toBe("normal");
    expect(volatilityBand(eb!.sTilde).lo).toBeCloseTo(0.67, 2);
    expect(volatilityBand(eb!.sTilde).hi).toBeCloseTo(1.49, 2);
  });

  it("example 2: a volatile creator, 3.39x but z 1.35, not a breakout", () => {
    const eb = ebBaseline(ys([2_000, 9_000, 4_000, 30_000, 6_000, 1_500]), fit, Math.log10(12_000));
    expect(eb!.m).toBeCloseTo(3.6901, 3);
    expect(eb!.s).toBeCloseTo(0.4842, 3);
    expect(eb!.sTilde).toBeCloseTo(0.3939, 3);
    expect(eb!.se2).toBeCloseTo(0.04062, 4);
    expect(eb!.prior).toBeCloseTo(3.8515, 3);
    expect(eb!.B).toBeCloseTo(0.5039, 3);
    expect(eb!.b).toBeCloseTo(3.7714, 3);
    const j = judge(Math.log10(20_000), eb!);
    expect(j.ratio).toBeCloseTo(3.39, 2);
    // GladOS's table prints z 1.35; (4.3010 - 3.7714) / 0.3939 is 1.3445, so
    // it rounded half up from the third decimal. Same verdict either way.
    expect(j.z).toBeCloseTo(1.3445, 3);
    expect(isBreakout({ ratio: j.ratio, z: j.z, confidence: "ok", judgedAgeH: 24 })).toBe(false);
    expect(volatilityClass(eb!.sTilde)).toBe("swingy");
  });

  it("MAD 0 gives a finite spread and a finite z", () => {
    const eb = ebBaseline(ys(Array(8).fill(10_000)), fit, Math.log10(40_000));
    expect(eb!.sTilde).toBeCloseTo(Math.sqrt((5 * 0.06) / 13), 6);
    expect(Number.isFinite(judge(4.5, eb!).z)).toBe(true);
  });

  it("n 4 gives no baseline", () => {
    expect(ebBaseline(ys([1, 2, 3, 4].map((x) => x * 1000)), fit, null)).toBeNull();
  });

  it("with fewer than 3 fit cells B is 0 and b is the median", () => {
    const f = fitEb([{ m: 4, s2: 0.01, n: 8, logF: 4 }, { m: 4.2, s2: 0.02, n: 6, logF: 4.5 }], "eb:x");
    expect(f.alpha).toBeNull();
    expect(f.flatPrior).toBeNull();
    const eb = ebBaseline(ys([12_000, 15_000, 9_000, 20_000, 11_000]), f, 4.6);
    expect(eb!.B).toBe(0);
    expect(eb!.b).toBeCloseTo(eb!.m, 10);
  });
});
