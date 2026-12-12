import { describe, expect, it } from "vitest";
import { normalizeApifyResults, nonNegative } from "@/shared/utils/post-normalizer";

describe("normalize: honest metrics (M03 W10, GladOS AC-04-2)", () => {
  it("IG likesCount -1 is null, not -1 and not 0", () => {
    const [p] = normalizeApifyResults("instagram", [{ shortCode: "a", likesCount: -1, commentsCount: 4, videoViewCount: 900 }]);
    expect(p.likes).toBeNull();
    expect(p.comments).toBe(4);
    expect(p.views).toBe(900);
  });
  it("absent saves and shares are null on Instagram, YouTube and LinkedIn", () => {
    for (const pl of ["instagram", "youtube", "linkedin"] as const) {
      const [p] = normalizeApifyResults(pl, [{ id: "x", url: "https://x.invalid/1" }]);
      expect(p.saves).toBeNull();
    }
  });
  it("TikTok collectCount is saves; absent counts are null", () => {
    const [p] = normalizeApifyResults("tiktok", [{ id: "t", playCount: 1000, collectCount: 24, shareCount: 19 }]);
    expect([p.views, p.saves, p.shares, p.comments]).toEqual([1000, 24, 19, null]);
  });
  it("X quotes are read for the action score", () => {
    const [p] = normalizeApifyResults("twitter", [{ id: "1", likeCount: 100, retweetCount: 10, replyCount: 4, quoteCount: 2 }]);
    expect([p.likes, p.shares, p.comments, p.quotes, p.views]).toEqual([100, 10, 4, 2, null]);
  });
  it("nonNegative", () => {
    expect([nonNegative(undefined, 3), nonNegative(-1, 3), nonNegative("12"), nonNegative(NaN), nonNegative(null)]).toEqual([3, null, 12, null, null]);
  });
});
