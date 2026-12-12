import { describe, expect, it } from "vitest";
import { bandOf, grade, pairedBootstrap, pairwiseAccuracy, type Prediction } from "@/modules/lab/ledger/grade";

const p = (id: string, band: Prediction["band"], score: number, frozenAt = "2026-10-01T00:00:00Z"): Prediction => ({ id, predictor: "brody", subjectId: id, creatorId: "me", band, score, frozenAt });

describe("ledger grading at 7 days (M03-S14)", () => {
  const outcomes = new Map([
    ["a", { subjectId: "a", ratio7d: 2.0, postedAt: "2026-10-02T00:00:00Z" }],
    ["b", { subjectId: "b", ratio7d: 0.5, postedAt: "2026-10-02T00:00:00Z" }],
    ["c", { subjectId: "c", ratio7d: 4.0, postedAt: "2026-10-08T00:00:00Z" }],
  ]);
  it("grades only posts 7 days old and frozen before posting", () => {
    const g = grade([p("a", "above", 2), p("b", "above", 1), p("c", "breakout", 3), p("a", "above", 2, "2026-10-03T00:00:00Z")], outcomes, "2026-10-10T00:00:00Z");
    expect(g.map((x) => [x.id, x.landed, x.hit])).toEqual([["a", "above", true], ["b", "below", false]]);
  });
  it("bands", () => {
    expect([0.5, 1, 2, 3].map(bandOf)).toEqual(["below", "normal", "above", "breakout"]);
  });
  it("pairwise accuracy within a creator", () => {
    const g = grade([p("a", "above", 2), p("b", "normal", 1)], outcomes, "2026-10-10T00:00:00Z");
    expect(pairwiseAccuracy(g)).toEqual({ value: 1, pairs: 1 });
  });
  it("a paired bootstrap is deterministic and brackets the difference", () => {
    const pred = Array.from({ length: 30 }, (_, i) => i % 3 !== 0);
    const base = Array.from({ length: 30 }, (_, i) => i % 2 === 0);
    const a = pairedBootstrap(pred, base);
    expect(a).toEqual(pairedBootstrap(pred, base));
    expect(a.lo).toBeLessThanOrEqual(a.diff);
    expect(a.hi).toBeGreaterThanOrEqual(a.diff);
  });
});
