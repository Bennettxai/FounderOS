import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import yaml from "js-yaml";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { InternalController, InternalWorkspacesController } from "@/modules/internal/internal.controller";
import { INTERNAL_ROUTES } from "@/modules/internal/routes";
import { buildContract, CONTRACT_PATH } from "../../scripts/gen-contract";
import { CONTRACT_SCHEMAS } from "@/modules/internal/contract-schemas";
import { allViews, SCENARIOS } from "@/modules/lab/fakes/all-views";
import { FIXTURE_DIR, fixtureText } from "../../scripts/gen-fixtures";
import path from "node:path";

function controllerRoutes(): string[] {
  const out: string[] = [];
  for (const C of [InternalWorkspacesController, InternalController]) {
    const base = String(Reflect.getMetadata(PATH_METADATA, C)).replace(/^\/|\/$/g, "");
    for (const k of Object.getOwnPropertyNames(C.prototype)) {
      const fn = (C.prototype as Record<string, unknown>)[k];
      if (typeof fn !== "function") continue;
      const p = Reflect.getMetadata(PATH_METADATA, fn);
      const m = Reflect.getMetadata(METHOD_METADATA, fn);
      if (p === undefined || m === undefined) continue;
      const full = `/${[base, String(p).replace(/^\//, "")].filter(Boolean).join("/")}`.replace(/\/$/, "").replace(/:(\w+)/g, "{$1}");
      out.push(`${RequestMethod[m]} ${full}`);
    }
  }
  return out.sort();
}

describe("internal contract (M03-S04, W5)", () => {
  it("yaml paths equal controller routes", () => {
    const doc = yaml.load(readFileSync(CONTRACT_PATH, "utf8")) as { paths: Record<string, Record<string, unknown>> };
    const documented = Object.entries(doc.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`)).sort();
    expect(controllerRoutes()).toEqual(documented);
    expect(INTERNAL_ROUTES.map((r) => `${r.method} ${r.path}`).sort()).toEqual(documented);
  });
  it("openapi.internal.yaml is current", () => {
    expect(readFileSync(CONTRACT_PATH, "utf8")).toBe(buildContract());
  });
  it("response samples validate: every fixture view parses against its contract schema", () => {
    for (const s of SCENARIOS) {
      const v = allViews(s);
      for (const p of Object.values(v.pages)) CONTRACT_SCHEMAS.PageView.parse(p);
      for (const byId of Object.values(v.sheets)) for (const x of Object.values(byId)) CONTRACT_SCHEMAS.SheetView.parse(x);
      CONTRACT_SCHEMAS.AskView.parse(v.ask);
      CONTRACT_SCHEMAS.SetupView.parse(v.setup);
    }
  });
  it("the Go fake's fixtures are current", () => {
    for (const s of SCENARIOS) expect(readFileSync(path.join(FIXTURE_DIR, `${s}.json`), "utf8")).toBe(fixtureText(s));
  });
  it("the nine dead CINTEL frontend routes are not internal routes (§6.3 map)", () => {
    const paths = INTERNAL_ROUTES.map((r) => r.path);
    for (const dead of ["/analyze", "/enrich", "/transcript", "/reports/daily", "/insights", "/rss/fetch", "/scores/signals", "/scores/bundle", "/import/bulk"]) expect(paths.some((p) => p.endsWith(dead))).toBe(false);
  });
});
