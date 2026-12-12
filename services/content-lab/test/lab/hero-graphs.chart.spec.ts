import { describe, expect, it } from "vitest";
import { fixtureWorld } from "@/modules/lab/fakes/worlds";
import { measuresOf } from "@/modules/lab/view/common";
import { BREAKOUT_BAR, breakoutChart } from "@/modules/lab/view/hero-graphs";
import { buildPage } from "@/modules/lab/view/pages";
import type { TodayPageView } from "@/modules/lab/view/types";
import { addPost, addSource, world } from "./hero-graphs.helpers";

/** W10-07: today.hero_graphs.chart (GladOS breakoutChart, W10 §7.1). */
const chart = (w: ReturnType<typeof world>) => breakoutChart(w, { m: measuresOf(w) });

describe("breakouts chart", () => {
  it("draws judged tracked and owned posts from the last 14 days; the bar is 3x", () => {
    expect(BREAKOUT_BAR).toBe(3);
    const w = world();
    const t = addSource(w, 1);
    const me = addSource(w, 2, "owned", "brodyautomates");
    const watch = addSource(w, 3, "watch", "vendor");
    addPost(w, t, 2, 3); // a breakout at exactly the bar
    addPost(w, t, 3, 2.99);
    addPost(w, me, 4, 1.2);
    addPost(w, watch, 2, 9); // a watch account is not drawn
    addPost(w, t, 15, 5); // older than 14 days
    const v = chart(w);
    expect(v.threshold).toBe(3);
    expect(v.points.map((p) => [p.handle, p.ratio, p.breakout])).toEqual([
      ["@brodyautomates", 1.2, false],
      ["@creator1", 2.99, false],
      ["@creator1", 3, true],
    ]);
    expect(v.points[0].title).toBe("@brodyautomates: 1.2x at 4d");
    expect(v.points[2].href).toBe(`?post=${v.points[2].post_id}`);
  });

  it("y runs 0.1 to 10 on a log scale, extended to 30 when a point passes 10; guides inside the domain, 1x and 3x emphasized, 3x dashed", () => {
    const w = world();
    const t = addSource(w, 1);
    addPost(w, t, 2, 0.05);
    addPost(w, t, 2, 9.5);
    const v = chart(w);
    expect(v.y_domain).toEqual([0.1, 10]);
    expect(v.guides).toEqual([
      { value: 0.1, label: "0.1x", emphasis: false, dashed: false },
      { value: 0.3, label: "0.3x", emphasis: false, dashed: false },
      { value: 1, label: "1x", emphasis: true, dashed: false },
      { value: 3, label: "3x", emphasis: true, dashed: true },
      { value: 10, label: "10x", emphasis: false, dashed: false },
    ]);
    // A point under the floor draws on it; its ratio stays the real one.
    expect(v.points.find((p) => p.ratio === 0.05)?.y).toBe(0.1);
    addPost(w, t, 2, 42);
    const v2 = chart(w);
    expect(v2.y_domain).toEqual([0.1, 30]);
    expect(v2.guides.map((g) => g.value)).toEqual([0.1, 0.3, 1, 3, 10, 30]);
    expect(v2.points.find((p) => p.ratio === 42)?.y).toBe(30);
    expect(v2.x_domain).toEqual([14, 0]);
    expect(v2.x_ticks.map((x) => x.label)).toEqual(["14d ago", "7d", "now"]);
    expect(v2.band).toEqual({ from: 7, to: 0, label: "Last 7 days" });
  });

  it("this week means a breakout posted in the last 7 days; points draw field, breakouts, then this week's glowing", () => {
    const w = world();
    const t = addSource(w, 1);
    addPost(w, t, 6.9, 4);
    addPost(w, t, 7.1, 4);
    addPost(w, t, 1, 0.9);
    addPost(w, t, 10, 1.5);
    const v = chart(w);
    expect(v.points.map((p) => [p.level, p.age_d, p.this_week])).toEqual([
      ["field", 10, false],
      ["field", 1, false],
      ["breakout", 7.1, false],
      ["glow", 6.9, true],
    ]);
    expect(v.this_week).toBe(1);
    expect(v.last_week).toBe(1);
    expect(v.summary).toBe("4 posts from the last 14 days by age and ratio to their creator's normal. 1 broke out this week, 1 the week before. Highest: @creator1 at 4.0x.");
  });

  it("posts with no ratio are not drawn and are counted", () => {
    const w = world();
    const t = addSource(w, 1);
    addPost(w, t, 2, null);
    addPost(w, t, 3, null);
    addPost(w, t, 4, 1);
    const v = chart(w);
    expect(v.points).toHaveLength(1);
    expect(v.not_drawn).toBe(2);
    expect(v.not_drawn_text).toBe("2 not drawn: not judged yet");
  });

  it("no judged posts: empty with Schedule runs; no Apify key: not configured", () => {
    const w = world();
    addSource(w, 1);
    expect(chart(w)).toMatchObject({ state: "empty", summary: "No judged posts from your creators in the last 14 days.", action: { label: "Schedule runs", href: "?setup=schedule" }, points: [] });
    expect((buildPage(fixtureWorld("blocked"), "today") as TodayPageView).hero_graphs.chart).toMatchObject({ state: "not_configured", points: [] });
  });

  it("the caption carries the most urgent open window, or none", () => {
    const full = (buildPage(fixtureWorld("full"), "today") as TodayPageView).hero_graphs.chart;
    expect(full.window).toMatchObject({ name: "Claude Code skills", closes_in: "13 days", href: expect.stringMatching(/^\?event=/) });
    expect((buildPage(fixtureWorld("quiet"), "today") as TodayPageView).hero_graphs.chart.window).toBeNull();
  });
});
