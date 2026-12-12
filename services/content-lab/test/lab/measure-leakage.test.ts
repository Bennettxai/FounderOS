import { describe, expect, it } from "vitest";
import { computeMeasures, followersAsOf } from "@/modules/lab/measure/compute";
import type { MeasurePost } from "@/modules/lab/measure/types";

const H = 3_600_000;
const base = Date.parse("2026-09-01T00:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

function post(id: string, dayOffset: number, views24: number, owned = true, extra: { h: number; v: number }[] = []): MeasurePost {
  const posted = base + dayOffset * 24 * H;
  return {
    id, sourceId: "src", platform: "instagram", contentType: "reel", postedAt: iso(posted), owned,
    reads: [{ h: 24, v: views24 }, ...extra].map((r) => ({ capturedAt: iso(posted + r.h * H), views: r.v, likes: Math.round(r.v / 20), comments: 5, shares: 2, saves: null })),
  };
}

describe("leakage guards (M03 §6.4, GladOS 04 §6)", () => {
  const history = [10_000, 12_000, 9_000, 11_000, 13_000, 10_500, 9_500, 12_500].map((v, i) => post(`h${i}`, i, v));
  const target = post("t", 10, 60_000);

  it("a backtest asOf sees no read captured after it", () => {
    const asOf = iso(base + 10 * 24 * H + 30 * H); // the target is 30 h old
    const before = computeMeasures({ asOf, posts: [...history, target] }).measures.find((m) => m.postId === "t");
    const future = post("t", 10, 60_000, true, [{ h: 200, v: 900_000 }]);
    const withFuture = computeMeasures({ asOf, posts: [...history, future] }).measures.find((m) => m.postId === "t");
    expect(before?.ratio).not.toBeNull();
    expect(withFuture?.ratio).toBeCloseTo(before!.ratio!, 10);
    expect(withFuture?.judgeAgeH).toBe(24);
  });

  it("posts after asOf are invisible", () => {
    const asOf = iso(base + 5 * 24 * H);
    const r = computeMeasures({ asOf, posts: [...history, target] });
    expect(r.measures.find((m) => m.postId === "t")).toBeUndefined();
  });

  it("followers are as of posting, not as of today", () => {
    const reads = [{ capturedAt: "2026-09-01T00:00:00Z", followers: 1000 }, { capturedAt: "2026-10-01T00:00:00Z", followers: 50_000 }];
    expect(followersAsOf(reads, "2026-09-15T00:00:00Z")).toBe(1000);
    expect(followersAsOf(reads, "2026-08-01T00:00:00Z")).toBeNull();
  });

  it("the 24 h breakout is age matched against earlier posts only", () => {
    const asOf = iso(base + 10 * 24 * H + 30 * H);
    const m = computeMeasures({ asOf, posts: [...history, target] }).measures.find((x) => x.postId === "t")!;
    expect(m.baselineN).toBe(8);
    expect(m.ratio!).toBeGreaterThan(4);
    const first = computeMeasures({ asOf, posts: [...history, target] }).measures.find((x) => x.postId === "h0")!;
    expect(first.ratio).toBeNull();
  });
});
