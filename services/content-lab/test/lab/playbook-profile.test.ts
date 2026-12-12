import { describe, expect, it } from "vitest";
import { FAMILY_MIN_CASES, familyProfile, minesPatterns, sampleControls, type ProfilePost } from "@/modules/lab/playbook/profile";

/**
 * M7 (M03 §6.4): the case-control profile per format family. Cases are
 * breakouts; controls are non-breakouts sampled with a recorded probability;
 * each feature's lift is an odds ratio with a 90 % interval; clickbait and
 * outside-pushed posts never enter mining.
 */
const mk = (i: number, breakout: boolean, hook: string, extra: Partial<ProfilePost> = {}): ProfilePost => ({ id: `p${i}`, family: "Screen recording", isBreakout: breakout, quadrant: null, exo: false, features: { hook_form: hook }, ...extra });

describe("playbook profile (M03-S15)", () => {
  it("a feature with 8+ cases, 3+ controls and an interval above 1 shows", () => {
    const cases = [...Array.from({ length: 14 }, (_, i) => mk(i, true, "results_first")), ...Array.from({ length: 2 }, (_, i) => mk(20 + i, true, "question"))];
    const controls = [...Array.from({ length: 4 }, (_, i) => mk(100 + i, false, "results_first")), ...Array.from({ length: 16 }, (_, i) => mk(200 + i, false, "question"))];
    const prof = familyProfile("Screen recording", cases, controls);
    expect(prof.gated).toBe(false);
    const row = prof.rows.find((r) => r.value === "results_first")!;
    expect(row.cases).toBe(14);
    expect(row.controls).toBe(4);
    expect(row.lo).toBeGreaterThan(1);
    expect(prof.rows.find((r) => r.value === "question")).toBeUndefined();
  });
  it("controls are sampled with a recorded probability", () => {
    const pool = Array.from({ length: 40 }, (_, i) => mk(i, false, "q"));
    const s = sampleControls(pool, 10);
    expect(s.every((x) => x.p === 0.25)).toBe(true);
    expect(s).toEqual(sampleControls(pool, 10));
  });
});

describe("playbook profile: the numbers (M7)", () => {
  const cases = [...Array.from({ length: 14 }, (_, i) => mk(i, true, "results_first")), ...Array.from({ length: 2 }, (_, i) => mk(20 + i, true, "question"))];
  const controls = [...Array.from({ length: 4 }, (_, i) => mk(100 + i, false, "results_first")), ...Array.from({ length: 16 }, (_, i) => mk(200 + i, false, "question"))];

  it("the lift is the odds ratio with a 0.5 correction, and its 90 % Woolf interval", () => {
    const row = familyProfile("Screen recording", cases, controls).rows.find((r) => r.value === "results_first")!;
    // a 14, b 2, c 4, d 16.
    const or = (14.5 * 16.5) / (2.5 * 4.5);
    const se = Math.sqrt(1 / 14.5 + 1 / 2.5 + 1 / 4.5 + 1 / 16.5);
    expect(row.lift).toBeCloseTo(or, 10);
    expect(row.lo).toBeCloseTo(Math.exp(Math.log(or) - 1.645 * se), 10);
    expect(row.hi).toBeCloseTo(Math.exp(Math.log(or) + 1.645 * se), 10);
    expect(row.confirmed).toBe(row.lo > 1.5);
  });

  it("cases are breakouts and controls are not: the profile counts only those that mine", () => {
    const withNoise = [...cases, mk(300, true, "results_first", { exo: true }), mk(301, true, "results_first", { quadrant: "clickbait" })];
    const prof = familyProfile("Screen recording", withNoise, [...controls, mk(400, false, "question", { exo: true })]);
    expect(prof.cases).toBe(16);
    expect(prof.controls).toBe(20);
    expect(minesPatterns(mk(1, true, "x", { quadrant: "clickbait" }))).toBe(false);
    expect(minesPatterns(mk(1, true, "x", { exo: true }))).toBe(false);
  });

  it("a feature under 8 cases or 3 controls, or with an interval across 1, is hidden and counted", () => {
    const prof = familyProfile("Screen recording", cases, controls);
    expect(prof.rows.every((r) => r.cases >= 8 && r.controls >= 3 && r.lo > 1)).toBe(true);
    expect(prof.rows.some((r) => r.value === "question")).toBe(false);
    const thin = familyProfile("Screen recording", Array.from({ length: FAMILY_MIN_CASES }, (_, i) => mk(i, true, i % 2 ? "a" : "b")), Array.from({ length: 10 }, (_, i) => mk(100 + i, false, i % 2 ? "a" : "b")));
    expect(thin.rows).toEqual([]);
  });

  it("control sampling skips breakouts, clickbait and pushed posts, and records the probability", () => {
    const pool = [...Array.from({ length: 30 }, (_, i) => mk(i, false, "q")), mk(90, true, "q"), mk(91, false, "q", { quadrant: "clickbait" }), mk(92, false, "q", { exo: true })];
    const s = sampleControls(pool, 6);
    expect(s.every((x) => x.p === 0.2 && !x.post.isBreakout && minesPatterns(x.post))).toBe(true);
    expect(sampleControls(pool, 100).every((x) => x.p === 1)).toBe(true);
    expect(sampleControls([], 5)).toEqual([]);
  });
});
