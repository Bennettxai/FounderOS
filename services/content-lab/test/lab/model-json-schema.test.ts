import { describe, expect, it } from "vitest";
import { z } from "zod";
import { prepareScript } from "@/modules/lab/gen/scripts";
import { VsReplySchema } from "@/modules/lab/gen/ideas";
import { toOpenApiJsonSchema } from "@/shared/utils/json-schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking a generated JSON schema
type Json = Record<string, any>;

// The json_schema handed to the model kept the shape zod-to-json-schema gave it
// (openApi3, no $refs) when the fork moved to zod 4's z.toJSONSchema.
describe("structured-output json_schema (zod 4)", () => {
  it("the script schema: closed objects, optional defaults and catches, nullable", () => {
    const s = prepareScript({ title: "t", angle: "a", tension: null, grounding: ["p1"] }, { platform: "tiktok", duration_s: 60 }).calls[0].json_schema as Json;
    expect(s.$schema).toBeUndefined();
    expect(JSON.stringify(s)).not.toContain("$ref");
    expect(s.type).toBe("object");
    expect(s.additionalProperties).toBe(false);
    expect(s.required).toEqual(["sections"]);
    expect(s.properties.peakSection).toEqual({ type: "integer", nullable: true, default: null });
    const section = s.properties.sections.items;
    expect(section.required).toEqual(["spoken", "startPct", "endPct"]);
    expect(section.properties.type).toEqual({ type: "string", enum: ["hook", "setup", "claim", "demo", "evidence", "reveal", "payoff", "cta", "body"] });
    expect(s.properties.loops.items.properties.opens).toEqual({ type: "integer" });
  });

  it("the ideas schema keeps its candidate fields and required list", () => {
    const cand = (toOpenApiJsonSchema(VsReplySchema) as Json).properties.candidates.items;
    expect(cand.additionalProperties).toBe(false);
    expect(cand.required).toEqual(["title", "angle", "formatFamily", "probability"]);
    expect(cand.properties.clusterId).toEqual({ type: "string", minLength: 1, nullable: true, default: null });
    expect(cand.properties.angleClass.default).toBeUndefined();
  });

  it("follows zod 3's rules for tuples, loose objects, records and guids", () => {
    const s = toOpenApiJsonSchema(z.object({ pair: z.tuple([z.number().int(), z.string()]), open: z.object({ a: z.string() }).loose(), rec: z.record(z.string(), z.unknown()), id: z.guid(), any: z.unknown() }));
    expect(s).toEqual({
      type: "object",
      properties: {
        pair: { type: "array", minItems: 2, maxItems: 2, items: [{ type: "integer" }, { type: "string" }] },
        open: { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: true },
        rec: { type: "object", additionalProperties: {} },
        id: { type: "string", format: "uuid" },
        any: {},
      },
      required: ["pair", "open", "rec", "id"],
      additionalProperties: false,
    });
  });
});
