import { describe, expect, it } from "vitest";
import { detectStepJump } from "@/modules/lab/measure/exogenous";

describe("exogenous step jump (M03 §6.4 M1, GladOS AC-04-12)", () => {
  it("48 h 10,000, 72 h 11,000, 96 h 16,000 is flagged at 96 h", () => {
    expect(detectStepJump([{ ageH: 48, basis: 10_000 }, { ageH: 72, basis: 11_000 }, { ageH: 96, basis: 16_000 }])).toEqual({ flagged: true, atH: 96, jump: 5_000 });
  });
  it("a jump before 48 h is not flagged", () => {
    expect(detectStepJump([{ ageH: 12, basis: 1_000 }, { ageH: 24, basis: 1_200 }, { ageH: 36, basis: 9_000 }]).flagged).toBe(false);
  });
  it("small jumps stay unflagged", () => {
    expect(detectStepJump([{ ageH: 48, basis: 1_000 }, { ageH: 72, basis: 1_010 }, { ageH: 96, basis: 1_400 }]).flagged).toBe(false);
  });
});
