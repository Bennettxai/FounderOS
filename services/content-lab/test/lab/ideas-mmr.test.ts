import { describe, expect, it } from "vitest";
import { mmrSelect, QUOTAS } from "@/modules/lab/gen/mmr";
import { commitIdeas, HOOK_FORMS, TRIGGERS, type IdeaMaterial } from "@/modules/lab/gen/ideas";

const unit = (cosToA: number) => [cosToA, Math.sqrt(1 - cosToA * cosToA)];

describe("MMR with quotas (M03 §6.4 M4, GladOS 07 §7.3.5)", () => {
  it("the worked example keeps A then C (B is a near duplicate of A)", () => {
    // Vectors chosen so cos(A,B) 0.70, cos(A,C) 0.20, cos(A,D) 0.30; quotas off.
    const A = [1, 0, 0];
    const B = [0.7, Math.sqrt(1 - 0.49), 0];
    const C = [0.2, 0, Math.sqrt(1 - 0.04)];
    const D = [0.3, 0.2, Math.sqrt(1 - 0.09 - 0.04)];
    const mk = (id: string, rel: number, vector: number[], hookForm: string) => ({ id, title: id, rel, vector, hookForm, trigger: "curiosity", topic: id, untaken: true, probability: 0.5 });
    const { selected } = mmrSelect([mk("A", 0.8, A, "a"), mk("B", 0.78, B, "b"), mk("C", 0.6, C, "c"), mk("D", 0.55, D, "d")], 2, 0.6, { maxPerHookCell: 9, maxPerTopic: 9, minHookForms: 0, minUntakenAngles: 0, minTail: 0 });
    expect(selected.map((s) => s.id)).toEqual(["A", "C"]);
    void unit;
  });
});

function material(): IdeaMaterial {
  const posts = Array.from({ length: 12 }, (_, i) => ({ postId: `p${i}`, isBreakout: true, owned: false, angle: null, eventId: null, text: `breakout ${i}`, ratio: 3 + i }));
  return {
    clusters: [0, 1, 2, 3].map((c) => ({ id: `c${c}`, label: `cluster ${c}`, postIds: [`p${c * 3}`, `p${c * 3 + 1}`, `p${c * 3 + 2}`] })),
    events: [{ id: "e1", name: "Gemini 4", windowState: "open", taken: ["first_look"] }],
    posts,
    recentIdeas: [],
    exhaustedAngles: ["drama"],
    formats: ["Screen recording"],
  };
}

const words = ["agent", "inbox", "pricing", "voice", "browser", "spreadsheet", "calendar", "invoice", "editor", "notes", "search", "camera"];

describe("commitIdeas: 24 in, 10 out, quotas hold (M03-S11)", () => {
  it("keeps 10 grounded, deduped ideas and respects the hard caps", () => {
    const m = material();
    const rounds = [1, 2, 3].map((round) => ({
      round,
      json: {
        candidates: Array.from({ length: 8 }, (_, i) => {
          const k = (round - 1) * 8 + i;
          const c = k % 4;
          return {
            title: `${words[k % 12]} ${words[(k * 5 + 3) % 12]} test number ${k}`,
            clusterId: `c${c}`,
            eventId: null,
            angle: `angle ${k}`,
            angleClass: k === 23 ? "drama" : ["how_to", "comparison", "money", "real_examples", "hours_spent"][k % 5],
            hookForm: HOOK_FORMS[k % 6],
            trigger: TRIGGERS[k % 5],
            formatFamily: "Screen recording",
            evidence: [{ postId: `p${c * 3}` }, { postId: `p${c * 3 + 1}` }],
            probability: k % 4 === 0 ? 0.05 : 0.4,
          };
        }),
      },
    }));
    const r = commitIdeas(m, rounds);
    expect(r.candidates).toBe(24);
    expect(r.kept).toHaveLength(10);
    expect(r.dropped.find((d) => d.reason === "exhausted_angle")).toBeTruthy();
    const cells = new Map<string, number>();
    const topics = new Map<string, number>();
    for (const k of r.kept) {
      cells.set(`${k.hookForm}+${k.trigger}`, (cells.get(`${k.hookForm}+${k.trigger}`) ?? 0) + 1);
      topics.set(k.clusterId ?? "", (topics.get(k.clusterId ?? "") ?? 0) + 1);
    }
    expect(Math.max(...cells.values())).toBeLessThanOrEqual(QUOTAS.maxPerHookCell);
    expect(Math.max(...topics.values())).toBeLessThanOrEqual(QUOTAS.maxPerTopic);
    expect(new Set(r.kept.map((k) => k.hookForm)).size).toBeGreaterThanOrEqual(QUOTAS.minHookForms);
    expect(r.kept.filter((k) => k.probability < 0.1).length).toBeGreaterThanOrEqual(QUOTAS.minTail);
    expect(r.kept.map((k) => k.mmrRank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(r.spread_pct).not.toBeNull();
  });

  it("drops invented ids and owned evidence", () => {
    const m = material();
    m.posts.push({ postId: "mine", isBreakout: true, owned: true, angle: null, eventId: null });
    const r = commitIdeas(m, [{ round: 1, json: { candidates: [
      { title: "Uses an unknown cluster", clusterId: "nope", angle: "x y", formatFamily: "f", evidence: [{ postId: "p0" }, { postId: "p1" }], probability: 0.3 },
      { title: "Cites an owned post", clusterId: "c0", angle: "x y", formatFamily: "f", evidence: [{ postId: "p0" }, { postId: "mine" }], probability: 0.3 },
      { title: "Cites one post only", clusterId: "c0", angle: "x y", formatFamily: "f", evidence: [{ postId: "p0" }], probability: 0.3 },
    ] } }]);
    expect(r.kept).toHaveLength(0);
    expect(r.dropped.map((d) => d.reason)).toEqual(["unknown_cluster", "unknown_post", "not_grounded"]);
  });

  it("an invalid round is dropped, not fatal", () => {
    const r = commitIdeas(material(), [{ round: 1, json: "stub reply: not json" }]);
    expect(r.kept).toHaveLength(0);
    expect(r.dropped[0]).toEqual({ title: "round 1", reason: "invalid_json" });
  });
});
