import { describe, expect, it } from "vitest";
import { commitJudge, commitScript, nextVersion, prepareJudge, prepareScript, ScriptError } from "@/modules/lab/gen/scripts";

describe("script versions and judge (M03-S12)", () => {
  it("a save on the current base makes the next version", () => {
    expect(nextVersion(3, 3)).toBe(4);
  });
  it("a stale base answers 409", () => {
    try {
      nextVersion(4, 3);
      throw new Error("no throw");
    } catch (e) {
      expect(e).toBeInstanceOf(ScriptError);
      expect((e as ScriptError).status).toBe(409);
      expect((e as ScriptError).code).toBe("stale");
    }
  });
  it("commit asks for one regeneration when a block rule fails, then accepts", () => {
    const reply = { sections: [{ type: "hook", spoken: "I tried 3 tools", startPct: 0, endPct: 20 }, { type: "payoff", spoken: "done", startPct: 20, endPct: 100 }], loops: [{ id: "L1", question: "which", answer: "winner tool", opens: 0, closes: null }] };
    expect(commitScript(reply, "tiktok", false).regenerate).toBe(true);
    expect(commitScript(reply, "tiktok", true).regenerate).toBe(false);
    expect(() => commitScript("stub reply: nope", "tiktok", false)).toThrow(ScriptError);
  });
  it("prepare refuses silly durations", () => {
    expect(() => prepareScript({ title: "t", angle: "a", tension: null, grounding: [] }, { platform: "tiktok", duration_s: 5 })).toThrow(ScriptError);
  });
  it("the judge makes 2 calls per pair and counts both orders", () => {
    const { calls } = prepareJudge(["hook one", "hook two", "hook three"]);
    expect(calls).toHaveLength(6);
    const lean = commitJudge(["h1", "h2"], [{ pair: [0, 1], json: { winner: "A" } }, { pair: [1, 0], json: { winner: "B" } }]);
    expect(lean[0]).toMatchObject({ wins: 2, comparisons: 2, lean: 1 });
  });
});
