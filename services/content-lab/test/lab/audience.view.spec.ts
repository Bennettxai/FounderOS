import { describe, expect, it } from "vitest";
import { buildAudience } from "@/modules/lab/view/audience";
import { AudienceViewSchema } from "@/modules/lab/view/types";
import { fixtureWorld } from "@/modules/lab/fakes/worlds";
import { addSource, AS_OF, world } from "./hero-graphs.helpers";

/** W10-29: GET /internal/v1/audience, W04's Home read. */
const day = (n: number) => new Date(Date.parse(AS_OF) - n * 86_400_000).toISOString();

describe("audience view", () => {
  it("one row per owned account: followers, a 30-day series oldest first, the change in percent", () => {
    const w = world();
    const me = addSource(w, 1, "owned", "brodyautomates");
    addSource(w, 2, "tracked");
    me.followers = [
      { capturedAt: day(40), followers: 900 },
      { capturedAt: day(29), followers: 1000 },
      { capturedAt: day(10), followers: 1100 },
      { capturedAt: day(0), followers: 1200 },
    ];
    const v = buildAudience(w);
    expect(AudienceViewSchema.parse(v)).toEqual(v);
    expect(v.rows).toHaveLength(1);
    const r = v.rows[0];
    expect(r).toMatchObject({ platform: "instagram", handle: "@brodyautomates", followers: 1200, delta_pct: 20 });
    expect(r.series).toHaveLength(30);
    expect(r.series[0]).toBe(1000);
    expect(r.series[19]).toBe(1100);
    expect(r.series[29]).toBe(1200);
    expect(r.series.filter((x) => x === null)).toHaveLength(27);
  });

  it("nothing read is null, never 0", () => {
    const w = world();
    addSource(w, 1, "owned", "brodyautomates");
    const r = buildAudience(w).rows[0];
    expect(r.followers).toBeNull();
    expect(r.delta_pct).toBeNull();
    expect(r.series.every((x) => x === null)).toBe(true);
  });

  it("one reading gives followers but no change", () => {
    const w = world();
    const me = addSource(w, 1, "owned", "me");
    me.followers = [{ capturedAt: day(3), followers: 500 }];
    expect(buildAudience(w).rows[0]).toMatchObject({ followers: 500, delta_pct: null });
  });

  it("the fixture world reads both owned accounts", () => {
    expect(buildAudience(fixtureWorld("full")).rows.map((r) => [r.platform, r.handle])).toEqual([
      ["instagram", "@brodyautomates"],
      ["tiktok", "@brodyautomates"],
    ]);
  });
});
