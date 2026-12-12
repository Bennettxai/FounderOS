import { describe, expect, it } from "vitest";
import { familyProfile, gateEta, type ProfilePost } from "@/modules/lab/playbook/profile";

const mk = (i: number, breakout: boolean, hook: string, extra: Partial<ProfilePost> = {}): ProfilePost => ({ id: `p${i}`, family: "Screen recording", isBreakout: breakout, quadrant: null, exo: false, features: { hook_form: hook }, ...extra });

describe("playbook gates (M03-S15, GladOS 09 GateId)", () => {
  it("7 cases: the gate shows, no rows", () => {
    const cases = Array.from({ length: 7 }, (_, i) => mk(i, true, "results_first"));
    const controls = Array.from({ length: 20 }, (_, i) => mk(100 + i, false, "question"));
    const prof = familyProfile("Screen recording", cases, controls);
    expect(prof.gated).toBe(true);
    expect(prof.rows).toEqual([]);
    expect(gateEta(7, 1, "2026-11-23T00:00:00Z")).toBe("2026-11-30");
  });
  it("clickbait and outside-pushed posts never count", () => {
    const cases = Array.from({ length: 8 }, (_, i) => mk(i, true, "x", { quadrant: i < 2 ? "clickbait" : null }));
    expect(familyProfile("f", cases, Array.from({ length: 8 }, (_, i) => mk(50 + i, false, "y"))).cases).toBe(6);
  });
});
