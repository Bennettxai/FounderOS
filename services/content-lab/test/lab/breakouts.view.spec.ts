import { describe, expect, it } from "vitest";
import { fixtureWorld, fid } from "@/modules/lab/fakes/worlds";
import { buildPage } from "@/modules/lab/view/pages";
import type { BreakoutsPageView, TodayPageView } from "@/modules/lab/view/types";

/** W10-16: Breakouts takes `creator` (a source id) and `days`, so the network's Enter lands on that creator. */
describe("Breakouts: creator filter", () => {
  it("shows only that creator's posts, names it for the chip, and keeps the days window", () => {
    const w = fixtureWorld("full");
    const creator = fid("src_", 10);
    const v = buildPage(w, "breakouts", { creator, days: "30" }) as BreakoutsPageView;
    expect(v.filters.creator).toBe(creator);
    expect(v.filters.days).toBe(30);
    expect(v.creator).toEqual({ id: creator, handle: "@creator1" });
    expect(v.cards.length).toBeGreaterThan(0);
    expect(v.cards.every((c) => c.creator === "creator1")).toBe(true);
    const all = buildPage(w, "breakouts", { days: "30" }) as BreakoutsPageView;
    expect(all.cards.length).toBeGreaterThan(v.cards.length);
    expect(all.creator).toBeNull();
    expect(all.filters.creator).toBeNull();
  });

  it("an unknown creator id is ignored", () => {
    const v = buildPage(fixtureWorld("full"), "breakouts", { creator: fid("src_", 999) }) as BreakoutsPageView;
    expect(v.creator).toBeNull();
    expect(v.filters.creator).toBeNull();
  });

  it("every network node's href is a Breakouts query this page answers", () => {
    const t = buildPage(fixtureWorld("full"), "today") as TodayPageView;
    for (const n of t.hero_graphs.network.nodes) {
      const q = new URL(n.href, "http://x").searchParams;
      const v = buildPage(fixtureWorld("full"), "breakouts", Object.fromEntries(q)) as BreakoutsPageView;
      expect(v.creator?.id).toBe(n.id);
      expect(v.filters.days).toBe(30);
    }
  });
});
