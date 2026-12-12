import { describe, expect, it } from "vitest";
import { ebBaseline, fitEb } from "@/modules/lab/measure/eb";

describe("EB prior fit from follower snapshots (M03 §6.4 M2)", () => {
  const cells = Array.from({ length: 8 }, (_, i) => ({ m: 1.2 + 0.65 * (3.5 + i * 0.25) + (i % 2 ? 0.05 : -0.05), s2: 0.02, n: 10, logF: 3.5 + i * 0.25 }));

  it("8 cells fit an OLS prior and give B above 0", () => {
    const f = fitEb(cells, "eb:instagram:reel:24");
    expect(f.alpha).not.toBeNull();
    expect(f.beta).toBeCloseTo(0.65, 1);
    expect(f.tau2).toBeGreaterThanOrEqual(0.01);
    const eb = ebBaseline([4, 4.1, 4.05, 4.2, 3.95, 4.15, 4.0, 4.1].map((x) => x), f, 4.6);
    expect(eb!.B).toBeGreaterThan(0);
    expect(eb!.hasPrior).toBe(true);
  });

  it("3 to 7 cells use a flat median prior", () => {
    const f = fitEb(cells.slice(0, 4), "eb:x");
    expect(f.alpha).toBeNull();
    expect(f.flatPrior).not.toBeNull();
  });

  it("2 cells give b = m", () => {
    const f = fitEb(cells.slice(0, 2), "eb:x");
    const eb = ebBaseline([4, 4.1, 4.05, 4.2, 3.95], f, 4.6);
    expect(eb!.B).toBe(0);
    expect(eb!.b).toBe(eb!.m);
  });
});
