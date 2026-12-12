import { describe, expect, it } from "vitest";
import { fixtureWorld } from "@/modules/lab/fakes/worlds";
import { buildPage } from "@/modules/lab/view/pages";
import type { BreakoutsPageView, LedgerPageView, RadarPageView, TodayPageView } from "@/modules/lab/view/types";

/** W10-03, W10-10 to W10-14: Today's view model for the redesigned page. */
const today = (s: Parameters<typeof fixtureWorld>[0], f: Record<string, string> = {}) => buildPage(fixtureWorld(s), "today", f) as TodayPageView;

describe("Today (W10)", () => {
  it("hero_a.dots_prev: the 30 days before this period's 30, with both clouds and their n", () => {
    const t = today("full");
    expect(t.hero_a.dots).toHaveLength(30);
    expect(t.hero_a.dots_prev).toHaveLength(30);
    expect(t.hero_a.dots_prev[29].day < t.hero_a.dots[0].day).toBe(true);
    const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
    expect(day(t.hero_a.dots[0].day) - day(t.hero_a.dots_prev[29].day)).toBe(86_400_000);
    expect(t.hero_a.clouds).toEqual([
      { id: "prev", label: `The 30 days before: ${t.hero_a.dots_prev.filter((d) => d.lit).length} of 30 days with a post`, total: 30, lit: t.hero_a.dots_prev.filter((d) => d.lit).length },
      { id: "cur", label: `The last 30 days: ${t.hero_a.dots.filter((d) => d.lit).length} of 30 days with a post`, total: 30, lit: t.hero_a.dots.filter((d) => d.lit).length },
    ]);
    expect(t.hero_a.clouds[1].lit).toBe(7);
    // The worked example still holds.
    expect(t.hero_a.value.text).toBe("1.4x");
    expect(t.hero_a.delta?.text).toBe("+18%");
  });

  it("the platform pager's label and the hero numbers by platform", () => {
    expect(today("full").platform_label).toBe("All platforms");
    expect(today("full").platforms).toEqual(["instagram", "tiktok"]);
    expect(today("full", { platform: "tiktok" }).platform_label).toBe("tiktok");
  });

  it("your posts: up to 8 tiles and the total for Show all", () => {
    const t = today("full");
    expect(t.your_posts).toHaveLength(8);
    expect(t.your_posts_total).toBe(21);
  });

  it("launch radar cards carry the class and closes in; next to make carries the Studio state", () => {
    const t = today("full");
    expect(t.launches.map((l) => [l.name, l.class_label, l.closes_in])).toEqual([
      ["Claude Code skills", "Adopted", "13 days"],
      ["Gemini 4", "Spike", "42 hours"],
    ]);
    expect(t.next_to_make[0].studio).toEqual({ state: "not_sent", studio_idea_id: null, text: "Not sent" });
    const off = buildPage(fixtureWorld("full"), "today", {}, { studioOff: true }) as TodayPageView;
    expect(off.next_to_make[0].studio.state).toBe("studio_off");
  });

  it("the ledger card: predictions this month, pairwise with n, at chance until n 20", () => {
    expect(today("full").ledger).toEqual({ predictions: { value: 0, n: null, text: "0" }, pairwise: { value: 0.67, n: 9, text: "67%" }, note: "at chance until n 20" });
  });

  it("the setup bar shows until the first-run checklist is done", () => {
    expect(today("full").setup_bar).toBeNull();
    const fresh = today("fresh");
    expect(fresh.setup_bar).toEqual({ done: 2, total: 5, text: "Setup: 2 of 5 done" });
  });

  it("the brief cites this week's top niche breakouts", () => {
    const t = today("full");
    expect(t.brief?.cited).toHaveLength(3);
    expect(t.brief?.cited[0]).toMatchObject({ ratio_text: "6.2x" });
  });
});

describe("the other pages' W10 fields", () => {
  it("the frame's tab counts: open ideas and predictions graded in 30 days; none without Apify", () => {
    const t = today("full");
    expect(t.frame.open_ideas).toBe(5);
    expect(t.frame.graded_month).toBe(0);
    expect(today("blocked").frame.open_ideas).toBeNull();
    expect(today("blocked").frame.graded_month).toBeNull();
  });

  it("Radar: open windows with the 3 closing soonest, and every lane's closes in", () => {
    const r = buildPage(fixtureWorld("full"), "radar") as RadarPageView;
    expect(r.open.count.text).toBe("2");
    expect(r.open.soonest.map((x) => [x.name, x.closes_in])).toEqual([
      ["Gemini 4", "42 hours"],
      ["Claude Code skills", "13 days"],
    ]);
    expect(r.lanes.every((l) => l.closes_in.length > 0)).toBe(true);
  });

  it("Ledger: the calibration as a figure with its note", () => {
    const l = buildPage(fixtureWorld("full"), "ledger") as LedgerPageView;
    expect(l.calibration_figure).toBe("6 of 9");
    expect(l.calibration_note).toBe("at chance until n 20");
    expect((buildPage(fixtureWorld("fresh"), "ledger") as LedgerPageView).calibration_figure).toBeNull();
  });

  it("Breakouts: the field says how many posts it can't place", () => {
    const b = buildPage(fixtureWorld("thin"), "breakouts") as BreakoutsPageView;
    expect(b.field.not_drawn_text).toMatch(/^\d+ not drawn: no ratio, no depth or under 5 posts of baseline yet$/);
  });
});
