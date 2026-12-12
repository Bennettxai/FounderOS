import { describe, expect, it } from "vitest";
import { dueReads, planSnapshots } from "@/modules/lab/snapshots/planner";

const day = "2026-11-02";
const t = (hm: string) => new Date(`${day}T${hm}:00Z`);
const ig = (reads: string[] = []) => ({ id: "p1", platform: "instagram" as const, postedAt: `${day}T10:00:00Z`, owned: true, reads: reads.map((r) => ({ capturedAt: `${day}T${r}:00Z` })) });

describe("snapshot planner (M03-S09, GladOS AC-04-14 to 16)", () => {
  it("IG post at 10:00, tick 13:10 gives target 3 due", () => {
    expect(dueReads([ig()], t("13:10"))).toEqual([{ postId: "p1", platform: "instagram", targetH: 3, ageH: 3.167 }]);
  });
  it("a read at 13:05 then a tick at 13:40 gives nothing", () => {
    expect(dueReads([ig(["13:05"])], t("13:40"))).toEqual([]);
  });
  it("a tick at 12:20 gives nothing (outside tolPre)", () => {
    expect(dueReads([ig()], t("12:20"))).toEqual([]);
  });
  it("X post at 10:00 reads at 10:30, 11:00, 11:30, 12:00 and none after 48 h", () => {
    const x = { ...ig(), platform: "twitter" as const };
    for (const [hm, target] of [["10:30", 0.5], ["11:00", 1], ["11:30", 1.5], ["12:00", 2]] as const) {
      expect(dueReads([x], t(hm)).map((d) => d.targetH)).toEqual([target]);
    }
    expect(dueReads([x], new Date(Date.parse(`${day}T10:00:00Z`) + 49 * 3_600_000))).toEqual([]);
    expect(dueReads([x], new Date(Date.parse(`${day}T10:00:00Z`) + 200 * 3_600_000))).toEqual([]);
  });
  it("at 80 % of the line no 3 h or 12 h target is planned", () => {
    const posts = [ig(), { ...ig(), id: "p2", postedAt: `${day}T01:00:00Z` }];
    const thin = planSnapshots(posts, t("13:10"), { usedCents: 1800, capCents: 2200 });
    expect(thin.thinned).toBe(true);
    const targets = thin.reads.flatMap((r) => r.posts.map((p) => p.targetH));
    expect(targets).not.toContain(3);
    expect(targets).not.toContain(12);
    const full = planSnapshots(posts, t("13:10"), { usedCents: 100, capCents: 2200 });
    expect(full.reads.flatMap((r) => r.posts.map((p) => p.targetH))).toEqual(expect.arrayContaining([3, 12]));
  });
  it("at 100 % the line stops", () => {
    expect(planSnapshots([ig()], t("13:10"), { usedCents: 2200, capCents: 2200 })).toMatchObject({ stopped: true, reads: [] });
  });
  it("tracked posts are never planned", () => {
    expect(dueReads([{ ...ig(), owned: false }], t("13:10"))).toEqual([]);
  });
});
