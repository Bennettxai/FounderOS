import { describe, expect, it } from "vitest";
import { allViews, SCENARIOS } from "@/modules/lab/fakes/all-views";
import { contextOf } from "@/modules/lab/view/common";

describe("screen context (M03-S16, §7.5)", () => {
  it("every view's context is at most 4,000 chars", () => {
    for (const s of SCENARIOS) {
      const v = allViews(s);
      const all = [...Object.values(v.pages), ...Object.values(v.sheets).flatMap((x) => Object.values(x)), v.ask, v.setup] as { context: { summary: string; route: string } }[];
      for (const x of all) {
        expect(x.context.summary.length).toBeLessThanOrEqual(4000);
        expect(x.context.route).toMatch(/^\/lab/);
      }
    }
  });
  it("long summaries are clipped", () => {
    expect(contextOf("/lab", [], ["x".repeat(5000)]).summary.length).toBe(4000);
  });
});
