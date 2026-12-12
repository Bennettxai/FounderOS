import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listenTarget, PREFIX_EXCLUDE } from "@/listen";

describe("loopback bind (M03 W7)", () => {
  it("binds 127.0.0.1:3001 by default", () => {
    expect(listenTarget({})).toEqual({ host: "127.0.0.1", port: 3001 });
  });
  it("CONTENT_LAB_HOST overrides it deliberately", () => {
    expect(listenTarget({ CONTENT_LAB_HOST: "0.0.0.0", PORT: "4001" })).toEqual({ host: "0.0.0.0", port: 4001 });
  });
  it("main.ts uses listenTarget and never hard-codes 0.0.0.0", () => {
    const main = readFileSync(path.resolve(__dirname, "../../src/main.ts"), "utf8");
    expect(main).toContain("listenTarget()");
    expect(main).not.toContain('"0.0.0.0"');
    expect(PREFIX_EXCLUDE[0].path).toBe("internal/(.*)");
  });
  it("config.toml has the local project id and offset ports (W18)", () => {
    const toml = readFileSync(path.resolve(__dirname, "../../supabase/config.toml"), "utf8");
    expect(toml).toMatch(/project_id = "founderos-content-lab"/);
    expect(toml).not.toMatch(/nbcfilwevvsdmguxocsc/);
    expect(toml).toMatch(/port = 54421/);
    expect(toml).toMatch(/\[edge_runtime\]\nenabled = false/);
  });
});
