import { describe, expect, it } from "vitest";
import { windowFor, closesInText, noveltyByRule } from "@/modules/lab/radar/windows";
import { classify, confirmation, leadTimes, newWave, qualifies, robustZ, velocity } from "@/modules/lab/radar/rules";

describe("launch windows (M03-S13, GladOS 05 §10)", () => {
  it("the worked example: spike t0 2026-10-11T09:00Z, 9 of 14 covered at +30 h is closing, progress 0.18", () => {
    const w = windowFor({ klass: "spike", opensAt: "2026-10-11T09:00:00Z", coveredCreators: 9, activeTrackedCreators: 14 }, "2026-10-12T15:00:00Z");
    expect(w.state).toBe("closing");
    expect(w.reason).toBe("9 of 14 creators have covered it");
    expect(w.progress).toBeCloseTo(30 / 168, 3);
    expect(w.closingAt).toBe("2026-10-14T09:00:00.000Z");
    expect(w.closesAt).toBe("2026-10-18T09:00:00.000Z");
  });
  it("the crowd rule needs at least 5 active tracked creators", () => {
    expect(windowFor({ klass: "spike", opensAt: "2026-10-11T09:00:00Z", coveredCreators: 4, activeTrackedCreators: 4 }, "2026-10-12T15:00:00Z").state).toBe("open");
  });
  it("fading coverage closes early; the clock closes at 168 h", () => {
    expect(windowFor({ klass: "spike", opensAt: "2026-10-11T09:00:00Z", coveredCreators: 1, activeTrackedCreators: 10, latestCoverRatios: [0.5, 0.8, 0.9] }, "2026-10-12T15:00:00Z").state).toBe("closing");
    const closed = windowFor({ klass: "spike", opensAt: "2026-10-11T09:00:00Z", coveredCreators: 0, activeTrackedCreators: 0 }, "2026-10-19T09:00:00Z");
    expect(closed.state).toBe("closed");
    expect(closed.progress).toBe(1);
    expect(closesInText(closed, "2026-10-19T09:00:00Z")).toBe("closed");
  });
  it("adopted tools hold their window for 7 days", () => {
    expect(windowFor({ klass: "adopted", opensAt: "2026-10-11T09:00:00Z", coveredCreators: 0, activeTrackedCreators: 0 }, "2026-10-16T09:00:00Z").state).toBe("open");
  });
  it("novelty rules", () => {
    expect(noveltyByRule("Claude 5.5 Opus", { vendor: true, github: false, hf: false })).toBe("point_release");
    expect(noveltyByRule("Gemini 4", { vendor: true, github: false, hf: false })).toBe("new_flagship");
    expect(noveltyByRule("Claude comes to Excel", { vendor: true, github: false, hf: false })).toBe("new_surface");
    expect(noveltyByRule("tinyagent", { vendor: false, github: true, hf: false })).toBe("ecosystem");
  });
});

describe("t0 and confirmation (GladOS 05 §7)", () => {
  it("the worked example: HN 08:40 and HF 10:00 confirm by two sources at 08:40; a vendor tweet at 08:05 moves t0 earlier", () => {
    const two = confirmation([{ family: "hn", at: "2026-10-11T08:40:00.000Z", vendorLaunch: false }, { family: "hf", at: "2026-10-11T10:00:00.000Z", vendorLaunch: false }]);
    expect(two).toEqual({ t0: "2026-10-11T08:40:00.000Z", rule: "two_sources" });
    const withVendor = confirmation([{ family: "hn", at: "2026-10-11T08:40:00.000Z", vendorLaunch: false }, { family: "x", at: "2026-10-11T08:05:00.000Z", vendorLaunch: true }]);
    expect(withVendor?.t0).toBe("2026-10-11T08:05:00.000Z");
  });
  it("a vendor launch confirms alone; one other family does not; two families 73 h apart do not", () => {
    expect(confirmation([{ family: "vendor", at: "2026-10-11T08:00:00.000Z", vendorLaunch: false }])).toEqual({ t0: "2026-10-11T08:00:00.000Z", rule: "vendor" });
    expect(confirmation([{ family: "hn", at: "2026-10-11T08:00:00.000Z", vendorLaunch: false }])).toBeNull();
    expect(confirmation([{ family: "hn", at: "2026-10-11T08:00:00.000Z", vendorLaunch: false }, { family: "github", at: "2026-10-14T09:00:00.000Z", vendorLaunch: false }])).toBeNull();
  });
});

describe("spike or adopted (GladOS 05 §9)", () => {
  const day = (d: string, v: number) => ({ day: d, v });
  const pre = ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09"];
  it("decided at t0 + 96 h: a quiet run-up is a spike, steady interest is adopted; nothing before 96 h", () => {
    const spike = [...pre.map((d) => day(d, 1000)), day("2026-11-10", 1000), day("2026-11-11", 30000), day("2026-11-12", 20000), day("2026-11-13", 9000), day("2026-11-14", 5000)];
    expect(classify(spike, "2026-11-11T00:00:00Z", "2026-11-15T01:00:00Z", "unknown")).toBe("spike");
    expect(classify(spike, "2026-11-11T00:00:00Z", "2026-11-13T00:00:00Z", "unknown")).toBeNull();
    const adopted = [...pre.map((d) => day(d, 8000)), day("2026-11-11", 30000), day("2026-11-12", 25000), day("2026-11-13", 20000), day("2026-11-14", 18000)];
    expect(classify(adopted, "2026-11-11T00:00:00Z", "2026-11-15T01:00:00Z", "unknown")).toBe("adopted");
  });
  it("re-checked at t0 + 168 h: still 30 % of the peak a week on makes a spike adopted", () => {
    const s = [...pre.map((d) => day(d, 500)), day("2026-11-11", 30000), day("2026-11-12", 20000), day("2026-11-18", 12000)];
    expect(classify(s, "2026-11-11T00:00:00Z", "2026-11-16T00:00:00Z", "unknown")).toBe("spike");
    expect(classify(s, "2026-11-11T00:00:00Z", "2026-11-19T00:00:00Z", "spike")).toBe("adopted");
  });
  it("a new wave: half the old peak and twice the week before, after 7 days", () => {
    const s = [day("2026-11-11", 30000), day("2026-11-14", 2000), day("2026-11-15", 2000), day("2026-11-16", 2000), day("2026-11-17", 2000), day("2026-11-18", 2000), day("2026-11-19", 2000), day("2026-11-20", 16000)];
    expect(newWave(s, "2026-11-11T00:00:00Z")).toBe("2026-11-20T00:00:00.000Z");
    expect(newWave(s.slice(0, 7), "2026-11-11T00:00:00Z")).toBeNull();
  });
});

describe("ping velocity, robust z and qualifying (GladOS 05 §5)", () => {
  it("velocity: points over age at first sight, the change over the gap after", () => {
    expect(velocity({ source: "hn", metric: 400, prevMetric: null, sourceTime: "2026-10-11T08:40:00Z", firstSeenAt: "2026-10-11T09:12:00Z", prevSeenAt: null, lastSeenAt: "2026-10-11T09:12:00Z" })).toBeCloseTo(400 / (32 / 60), 3);
    expect(velocity({ source: "github", metric: 900, prevMetric: 600, sourceTime: "2026-10-11T00:00:00Z", firstSeenAt: "2026-10-11T00:00:00Z", prevSeenAt: "2026-10-11T08:00:00Z", lastSeenAt: "2026-10-11T09:00:00Z" })).toBe(300);
    expect(velocity({ source: "tiktok_cc", metric: 4, prevMetric: 20, sourceTime: "2026-10-11T00:00:00Z", firstSeenAt: "2026-10-10T00:00:00Z", prevSeenAt: "2026-10-10T09:00:00Z", lastSeenAt: "2026-10-11T09:00:00Z" })).toBe(16);
  });
  it("the worked example: median 4, MAD 3, a story at 40 points an hour is z 8.09; under 50 baseline pings z is null", () => {
    const base = [...Array(25).fill(1), ...Array(25).fill(7), 4];
    expect(robustZ(40, base)).toBeCloseTo(8.09, 2);
    expect(robustZ(40, base.slice(0, 49))).toBeNull();
  });
  it("qualifying rules per source", () => {
    const q = (o: Partial<Parameters<typeof qualifies>[0]>) => qualifies({ source: "hn", metric: null, rank: null, prevMetric: null, velocity: null, z: null, baselineN: 0, isLaunch: false, firstSeenAt: "2026-11-20T00:00:00Z", meta: {}, ...o });
    expect(q({ metric: 120 })).toEqual({ ok: true, reason: "HN: 120 points" });
    expect(q({ metric: 40, velocity: 31 }).ok).toBe(true);
    expect(q({ metric: 40, velocity: 31, baselineN: 60, z: 1 }).ok).toBe(false);
    expect(q({ source: "hf_models", rank: 4, meta: { createdAt: "2026-11-15T00:00:00Z" } })).toEqual({ ok: true, reason: "HF: trending #4" });
    expect(q({ source: "hf_models", rank: 4, meta: { createdAt: "2026-10-01T00:00:00Z" } }).ok).toBe(false);
    expect(q({ source: "hf_models", rank: 2, meta: { createdAt: "2026-11-15T00:00:00Z", reupload: true } }).ok).toBe(false);
    expect(q({ source: "github", metric: 900, meta: { created_at: "2026-11-18T00:00:00Z", trust: { ok: true, reason: "" } } }).ok).toBe(true);
    expect(q({ source: "github", metric: 900, meta: { created_at: "2026-11-18T00:00:00Z", trust: { ok: false, reason: "GitHub: stars look bought" } } })).toEqual({ ok: false, reason: "GitHub: stars look bought" });
    expect(q({ source: "producthunt", metric: 300 }).ok).toBe(true);
    expect(q({ source: "tiktok_cc", metric: 5, prevMetric: 15 }).ok).toBe(true);
    expect(q({ source: "tiktok_cc", metric: 5, prevMetric: 9 }).ok).toBe(false);
    expect(q({ source: "x", isLaunch: false }).ok).toBe(false);
  });
});

describe("lead-time ledger (GladOS 05 §13)", () => {
  it("hours from a family's first ping to the first tracked creator, per class and family", () => {
    const rows = leadTimes([
      { klass: "spike", firstByFamily: { hn: "2026-11-01T00:00:00Z", vendor: "2026-11-01T06:00:00Z" }, firstCreatorAt: "2026-11-01T12:00:00Z" },
      { klass: "spike", firstByFamily: { hn: "2026-11-05T10:00:00Z" }, firstCreatorAt: "2026-11-05T08:00:00Z" },
      { klass: "adopted", firstByFamily: { github: "2026-11-02T00:00:00Z" }, firstCreatorAt: null },
    ]);
    expect(rows).toEqual([
      { class: "spike", family: "hn", leads: [12, -2] },
      { class: "spike", family: "vendor", leads: [6] },
    ]);
  });
});
