import { describe, expect, it } from "vitest";
import { cellKey, metricBasis, perView, xActionScore } from "@/modules/lab/measure/platform";
import { dailyCumulative, peakDayShare, trajectoryClass } from "@/modules/lab/measure/trajectory";

const read = (o: Partial<Record<string, number | null>>) => ({ capturedAt: "2026-10-02T00:00:00Z", views: null, likes: null, comments: null, shares: null, saves: null, ...o });

describe("platform corrections (M03 §6.4 M1, GladOS AC-04-10)", () => {
  it("x_action is 90 for likes 100, shares 10, replies 4, quotes 2", () => {
    expect(xActionScore({ likes: 100, shares: 10, comments: 4, quotes: 2 })).toBe(90);
    expect(metricBasis("twitter", read({ likes: 100, shares: 10, comments: 4, quotes: 2 }))).toEqual({ basis: "x_action", value: 90 });
    expect(metricBasis("twitter", read({ views: 5000, likes: 100 }))).toEqual({ basis: "views", value: 5000 });
  });
  it("Shorts either side of 2025-03-31 land in different cells", () => {
    const a = cellKey({ sourceId: "s1", platform: "youtube", contentType: "short", postedAt: "2025-03-30T12:00:00Z" });
    const b = cellKey({ sourceId: "s1", platform: "youtube", contentType: "short", postedAt: "2025-04-02T12:00:00Z" });
    expect(a).not.toBe(b);
  });
  it("LinkedIn is judged on reactions", () => {
    expect(metricBasis("linkedin", read({ likes: 10, comments: 3, shares: 2 }))).toEqual({ basis: "li_reactions", value: 15 });
  });
  it("TikTok shares and saves per view; unknown saves stay null", () => {
    expect(perView({ views: 1000, shares: 19, saves: 24 })).toEqual({ sharesPerView: 0.019, savesPerView: 0.024 });
    expect(perView({ views: 1000, shares: 19, saves: null }).savesPerView).toBeNull();
  });
  it("trajectory: the 04 §3.9 example is critical (share 0.571)", () => {
    const cum = [40000, 52000, 58000, 61000, 63000, 64500, 65500, 66500, 67300, 68000, 68600, 69200, 69600, 70000];
    const snaps = cum.map((v, i) => ({ ageH: (i + 1) * 24, basis: v }));
    const d = dailyCumulative(snaps)!;
    expect(peakDayShare(d)).toBeCloseTo(0.571, 3);
    expect(trajectoryClass(peakDayShare(d))).toBe("critical");
    expect(dailyCumulative([{ ageH: 24, basis: 1 }, { ageH: 120, basis: 5 }, { ageH: 340, basis: 9 }])).toBeNull();
  });
});
