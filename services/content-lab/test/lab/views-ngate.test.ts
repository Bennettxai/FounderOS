import { describe, expect, it } from "vitest";
import { allViews, SCENARIOS } from "@/modules/lab/fakes/all-views";
import { AskViewSchema, PAGE_SCHEMAS, SetupViewSchema, SHEET_SCHEMAS } from "@/modules/lab/view/types";

function nums(v: unknown, path = "$", out: { path: string; n: Record<string, unknown> }[] = []) {
  if (Array.isArray(v)) v.forEach((x, i) => nums(x, `${path}[${i}]`, out));
  else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("value" in o && "n" in o && "text" in o && typeof o.text === "string") out.push({ path, n: o });
    for (const [k, x] of Object.entries(o)) nums(x, `${path}.${k}`, out);
  }
  return out;
}

describe("view models: the n gate (M03-S16)", () => {
  for (const s of SCENARIOS) {
    it(`${s}: every Num with n under 5 has value null and text "not enough yet"`, () => {
      const v = allViews(s);
      for (const { path, n } of nums(v)) {
        if (typeof n.n === "number" && n.n < 5 && path.indexOf(".judge[") < 0) {
          expect({ path, value: n.value, text: n.text }).toEqual({ path, value: null, text: "not enough yet" });
        }
        if (n.value === null) expect(["not enough yet", "Not reported"], path).toContain(n.text);
      }
    });
    it(`${s}: every view matches its schema`, () => {
      const v = allViews(s);
      for (const [p, view] of Object.entries(v.pages)) PAGE_SCHEMAS[p as keyof typeof PAGE_SCHEMAS].parse(view);
      for (const [k, byId] of Object.entries(v.sheets)) for (const view of Object.values(byId)) SHEET_SCHEMAS[k as keyof typeof SHEET_SCHEMAS].parse(view);
      AskViewSchema.parse(v.ask);
      SetupViewSchema.parse(v.setup);
    });
  }
  it("no view carries a pre-publish virality score", () => {
    const text = JSON.stringify(allViews("full"));
    expect(text).not.toMatch(/viral_score|virality/i);
  });
});
