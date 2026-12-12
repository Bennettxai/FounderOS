import { describe, expect, it } from "vitest";
import { buildPage } from "@/modules/lab/view/pages";
import { PAGES } from "@/modules/lab/view/types";
import { fixtureWorld, FIXTURE_IDS } from "@/modules/lab/fakes/worlds";
import type { TodayPageView, BreakoutsPageView, PlaybookPageView, LedgerPageView } from "@/modules/lab/view/types";

describe("view models: states (M03-S16, §3.11)", () => {
  const cases = [["blocked", "not_configured"], ["fresh", "empty"], ["thin", "thin"], ["full", "ready"], ["running", "running"], ["degraded", "degraded"]] as const;
  for (const [world, state] of cases) {
    it(`${world} gives ${state} on every page`, () => {
      for (const p of PAGES) expect(buildPage(fixtureWorld(world), p).frame.mode.state).toBe(state);
    });
  }
  it("not_configured names the Apify key and links to Connections", () => {
    expect(buildPage(fixtureWorld("blocked"), "today").frame.mode).toMatchObject({ banner: "Content Lab needs an Apify key", setup: "/connections#apify" });
  });

  it("Today on full: Hero A 1.4x and +18%, tone up", () => {
    const t = buildPage(fixtureWorld("full"), "today") as TodayPageView;
    expect(t.hero_a.value.text).toBe("1.4x");
    expect(t.hero_a.delta?.text).toBe("+18%");
    expect(t.hero_a.tone).toBe("up");
    expect(t.hero_b.sub).toMatch(/^of \d+ tracked posts$/);
    // The most urgent window is the one closing first (Claude Code skills).
    expect(t.window?.event_id).toBe(FIXTURE_IDS.skills);
    expect(t.window?.state).toBe("closing");
  });
  it("Today on thin: not enough yet and no delta", () => {
    const t = buildPage(fixtureWorld("thin"), "today") as TodayPageView;
    expect(t.hero_a.value).toMatchObject({ value: null, text: "not enough yet" });
    expect(t.hero_a.delta).toBeNull();
  });
  it("Today before the age-matched layer: label says so and delta is hidden", () => {
    const w = fixtureWorld("full");
    w.ageMatched = false;
    const t = buildPage(w, "today") as TodayPageView;
    expect(t.hero_a.label).toBe("Your posts vs your normal (not age-matched yet)");
    expect(t.hero_a.delta).toBeNull();
  });
  it("Breakouts: Dual-High only on thin says not enough yet", () => {
    expect((buildPage(fixtureWorld("thin"), "breakouts", { dual_high: "1" }) as BreakoutsPageView).dual_high_gate).toBe("not enough yet");
    expect((buildPage(fixtureWorld("full"), "breakouts", { dual_high: "1" }) as BreakoutsPageView).dual_high_gate).toBeNull();
  });
  it("Playbook: a family under the gate shows the gate and readiness date, no rows", () => {
    const p = buildPage(fixtureWorld("thin"), "playbook") as PlaybookPageView;
    expect(p.gate?.text).toMatch(/needs 8 breakouts and 8 controls/);
    expect(p.gate?.eta).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(p.lifts).toEqual([]);
  });
  it("Ledger: calibration at n 9 and the hidden predictor line", () => {
    const l = buildPage(fixtureWorld("full"), "ledger") as LedgerPageView;
    expect(l.calibration).toBe("When your pick said Above your normal, it landed there 6 of 9 times (n 9, at chance until n 20)");
    const sh = l.predictors.find((x) => x.id === "sh_24h")!;
    expect(sh.hidden).toBe(true);
    expect(sh.reason).toBe("Hidden: 24-hour forecast has 7 graded posts. It shows once it beats your normal on 20.");
    expect(l.predictors.find((x) => x.id === "creator_median")).toMatchObject({ hidden: false, never_hidden: true });
  });
});
