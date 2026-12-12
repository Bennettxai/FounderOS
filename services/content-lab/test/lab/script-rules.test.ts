import { describe, expect, it } from "vitest";
import { passes, runRules, type ScriptBody } from "@/modules/lab/gen/rules";

const good: ScriptBody = {
  platform: "instagram",
  sections: [
    { type: "hook", spoken: "I built a Claude agent that answers my email in 4 seconds", startPct: 0, endPct: 10 },
    { type: "setup", spoken: "Here is the inbox before it ran", startPct: 10, endPct: 40 },
    { type: "demo", spoken: "Watch it read the thread and draft the reply with the invoice attached", startPct: 40, endPct: 75 },
    { type: "payoff", spoken: "The trick is the reply template it reads first", startPct: 75, endPct: 92 },
    { type: "cta", spoken: "Follow for the template", startPct: 92, endPct: 100 },
  ],
  loops: [{ id: "L1", question: "How does it reply so fast?", answer: "the reply template", opens: 0, closes: 2 }],
  withheld: "the template",
  peakSection: 3,
  endType: "payoff",
  cta: "Follow for the template.",
};

describe("script rule pack (M03-S12, GladOS 07 §7.6)", () => {
  it("a good script passes and every rule is ok", () => {
    const r = runRules(good);
    expect(passes(r)).toBe(true);
    expect(r.filter((x) => !x.ok)).toEqual([]);
  });
  it("a loop that never closes blocks", () => {
    const r = runRules({ ...good, loops: [{ ...good.loops[0], closes: null }] });
    expect(passes(r)).toBe(false);
    expect(r.find((x) => x.id === "loops-closed")?.detail).toBe("Loop L1 opens in hook and never closes.");
  });
  it("a cut answer line surfaces the block", () => {
    const sections = good.sections.map((s, i) => (i === 2 ? { ...s, spoken: "That is it" } : s));
    expect(runRules({ ...good, sections }).find((x) => x.id === "loops-closed")?.ok).toBe(false);
  });
  it("no referent, two CTAs and a late promise warn", () => {
    const r = runRules({ ...good, sections: [{ ...good.sections[0], spoken: "nobody is talking about this new thing" }, ...good.sections.slice(1)], cta: "Follow. Comment yes." });
    expect(r.find((x) => x.id === "hook-referent")?.detail).toBe("No named tool, number or person in the hook.");
    expect(r.find((x) => x.id === "one-cta")?.detail).toBe("2 CTAs. Keep one.");
    expect(passes(r)).toBe(true);
  });
  it("a react without an own beat blocks", () => {
    expect(passes(runRules({ ...good, react: true }))).toBe(false);
  });
  it("the concreteness rule says the lexicon is missing (never committed)", () => {
    expect(runRules(good)[0]).toMatchObject({ id: "hook-concreteness", severity: "info", ok: true, detail: "Lexicon not installed. Fetch it in Setup." });
  });
});
