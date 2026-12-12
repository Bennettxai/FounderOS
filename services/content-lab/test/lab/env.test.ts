import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ENV_NAMES, envValidationSchema } from "@/config/env.validation";

const example = readFileSync(path.resolve(__dirname, "../../.env.example"), "utf8");
const names = [...example.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]);

describe("one env schema (M03 W6, W15)", () => {
  it(".env.example lists exactly the schema's names", () => {
    expect([...names].sort()).toEqual([...ENV_NAMES].sort());
  });
  it(".env.example plus fake values boots (optional keys empty)", () => {
    const env = Object.fromEntries(names.map((n) => [n, ""]));
    Object.assign(env, { SUPABASE_URL: "http://127.0.0.1:54421", SUPABASE_SERVICE_ROLE_KEY: "fake", SUPABASE_ANON_KEY: "fake", DATABASE_URL: "postgresql://x", FOS_INTERNAL_DB_URL: "postgresql://y", INTERNAL_API_KEY: "x".repeat(32) });
    const v = envValidationSchema.parse(env);
    expect(v.CONTENT_LAB_HOST).toBe("127.0.0.1");
    expect(v.FOS_MODE).toBe("1");
    expect(v.GEMINI_API_KEY).toBeUndefined();
    expect(v.RSSHUB_URL).toBeUndefined();
  });
  it("a short INTERNAL_API_KEY fails", () => {
    expect(() => envValidationSchema.parse({ SUPABASE_URL: "http://x.invalid", SUPABASE_SERVICE_ROLE_KEY: "a", SUPABASE_ANON_KEY: "a", DATABASE_URL: "a", FOS_INTERNAL_DB_URL: "a", INTERNAL_API_KEY: "short" })).toThrow();
  });
  it("one Apify name: APIFY_TOKEN, never APIFY_API_TOKEN", () => {
    expect(ENV_NAMES).toContain("APIFY_TOKEN");
    expect(ENV_NAMES).not.toContain("APIFY_API_TOKEN");
  });
});
