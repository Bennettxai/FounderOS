import { describe, expect, it } from "vitest";
import { ANGLE_ORDER, ALL_TAKEN_COPY, angleByRule, recommendAngle } from "@/modules/lab/radar/angles";

describe("recommendAngle (M03-S13, GladOS 05 §12.4)", () => {
  it("is never null, even when every angle is taken", () => {
    const all = recommendAngle({ taken: ANGLE_ORDER });
    expect(all).toEqual({ angle: "first_look", allTaken: true, copy: ALL_TAKEN_COPY });
    for (let i = 0; i <= ANGLE_ORDER.length; i++) expect(recommendAngle({ taken: ANGLE_ORDER.slice(0, i) }).angle).toBeTruthy();
  });
  it("prior order first, untaken first", () => {
    expect(recommendAngle({ taken: [] }).angle).toBe("real_examples");
    expect(recommendAngle({ taken: ["real_examples"] }).angle).toBe("first_look");
  });
  it("a closing window moves how_to first", () => {
    expect(recommendAngle({ taken: [], windowState: "closing" }).angle).toBe("how_to");
  });
  it("own stats reorder once every angle has n 5", () => {
    const own = Object.fromEntries(ANGLE_ORDER.map((a, i) => [a, { median: a === "money" ? 9 : i, n: 5 }]));
    expect(recommendAngle({ taken: [], own }).angle).toBe("money");
  });
  it("keyword angles", () => {
    expect(angleByRule("Claude vs Gemini for coding")).toBe("comparison");
    expect(angleByRule("How to set up the new agent")).toBe("how_to");
    expect(angleByRule("I spent 40 hours with it")).toBe("hours_spent");
  });
});

describe("angle assignment (GladOS 05 §12.2 table)", () => {
  it("first rule wins, how_to before first_look", () => {
    expect(angleByRule("I Spent 100 Hours With GPT-6 Astra")).toBe("hours_spent");
    expect(angleByRule("Claude 5 vs GPT-6: which is better?")).toBe("comparison");
    expect(angleByRule("How I'd make money with Astra")).toBe("money");
    expect(angleByRule("Jev is HERE. How to use it")).toBe("how_to");
    expect(angleByRule("28 Insane Things Astra Can Do")).toBe("real_examples");
    expect(angleByRule("GPT-6 Astra: first look")).toBe("first_look");
    expect(angleByRule("Astra changes everything")).toBe("other");
    expect(angleByRule("The leaked memo about Astra")).toBe("drama");
  });
  it("the recommendation is never null for any taken set or window state", () => {
    for (const state of ["open", "closing", "closed", null] as const) for (let i = 0; i <= ANGLE_ORDER.length; i++) expect(recommendAngle({ taken: ANGLE_ORDER.slice(i), windowState: state }).angle).toBeTruthy();
  });
});
