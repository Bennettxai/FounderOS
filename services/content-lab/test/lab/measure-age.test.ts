import { describe, expect, it } from "vitest";
import { judgeAge, valueAtAge } from "@/modules/lab/measure/age";

const posted = "2026-10-01T00:00:00Z";
const at = (h: number) => new Date(Date.parse(posted) + h * 3_600_000).toISOString();

describe("valueAtAge (M03 §6.4 M1, GladOS 04 §3.1)", () => {
  it("interpolates 17 h 21,000 and 41 h 33,000 to 25,067 at 24 h", () => {
    const v = valueAtAge([{ capturedAt: at(17), basis: 21_000 }, { capturedAt: at(41), basis: 33_000 }], posted, 24, at(100));
    expect(v?.how).toBe("interpolated");
    expect(v?.views).toBe(25_067);
    expect(v?.y).toBeCloseTo(4.3991, 3);
  });

  it("uses a read within the tolerance when not bracketed", () => {
    const v = valueAtAge([{ capturedAt: at(25), basis: 10_000 }], posted, 24, at(100));
    expect(v).toMatchObject({ how: "nearest", views: 10_000 });
  });

  it("never extrapolates", () => {
    expect(valueAtAge([{ capturedAt: at(3), basis: 100 }, { capturedAt: at(6), basis: 200 }], posted, 24, at(100))).toBeNull();
  });

  it("refuses brackets wider than 3x or 168 h", () => {
    expect(valueAtAge([{ capturedAt: at(5), basis: 100 }, { capturedAt: at(40), basis: 900 }], posted, 24, at(100))).toBeNull();
  });

  it("only sees reads captured at or before asOf", () => {
    const snaps = [{ capturedAt: at(17), basis: 21_000 }, { capturedAt: at(41), basis: 33_000 }];
    expect(valueAtAge(snaps, posted, 24, at(30))).toBeNull();
  });

  it("judges at 6, 24, 72, 168 (X 6, 24) and calls under 6 h too new", () => {
    expect(judgeAge(5, "instagram")).toBeNull();
    expect(judgeAge(30, "instagram")).toBe(24);
    expect(judgeAge(500, "instagram")).toBe(168);
    expect(judgeAge(500, "twitter")).toBe(24);
  });
});
