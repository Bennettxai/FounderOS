import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { buildDb, SKIP_DB } from "../db/harness";
import { makeWorkspace } from "../db/fixtures";
import { headers, internalApp } from "./app";
import { INTERNAL_ROUTES } from "@/modules/internal/routes";

describe.skipIf(SKIP_DB)("internal tenancy (M03-S03, W11) on local Postgres", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  let app: NestFastifyApplication;
  let A: { ws: string; fos: string };
  let B: { ws: string; fos: string };
  const bIds: Record<string, string> = {};

  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_tenancy");
    app = await internalApp({ pool: db.internal });
    A = await makeWorkspace(db.internal, "A");
    B = await makeWorkspace(db.internal, "B");
    // B's rows (made as the admin, standing in for B's own activity).
    const src = await app.inject({ method: "POST", url: "/internal/v1/sources", headers: headers(B.ws, B.fos), payload: { platform: "instagram", handle: "same_handle", kind: "owned" } });
    bIds["source"] = src.json().id;
    const p = await db.admin.query(`INSERT INTO public.posts (workspace_id, creator_id, platform, post_url, posted_at) VALUES ($1, $2, 'instagram', 'https://x.invalid/b/1', now() - interval '10 days') RETURNING id`, [B.ws, bIds["source"]]);
    bIds["post"] = p.rows[0].id;
    bIds["idea"] = (await db.admin.query(`INSERT INTO public.lab_ideas (workspace_id, source, title, angle) VALUES ($1, 'create', 'B idea here', 'how_to') RETURNING id`, [B.ws])).rows[0].id;
    bIds["script"] = (await db.admin.query(`INSERT INTO public.lab_scripts (workspace_id, idea_id, platform, duration_s) VALUES ($1, $2, 'instagram', 30) RETURNING id`, [B.ws, bIds["idea"]])).rows[0].id;
    await db.admin.query(`INSERT INTO public.lab_script_versions (script_id, workspace_id, version, sections_json, created_by) VALUES ($1, $2, 1, '[]', 'user')`, [bIds["script"], B.ws]);
    bIds["run"] = (await db.admin.query(`INSERT INTO public.lab_runs (workspace_id, fos_run_id, line, kind, state) VALUES ($1, gen_random_uuid(), 'apify.sync', 'sync', 'running') RETURNING id`, [B.ws])).rows[0].id;
    bIds["test"] = (await db.admin.query(`INSERT INTO public.lab_tests (workspace_id, hypothesis, arms_json) VALUES ($1, 'B test', '[]') RETURNING id`, [B.ws])).rows[0].id;
    bIds["event"] = (await db.admin.query(`INSERT INTO public.lab_events (workspace_id, name) VALUES ($1, 'B event') RETURNING id`, [B.ws])).rows[0].id;
    await db.admin.query(`INSERT INTO public.lab_radar_items (workspace_id, source, family, external_id, title, source_time, event_id) VALUES ($1, 'hn', 'hn', 'b1', 'B story', now(), $2)`, [B.ws, bIds["event"]]);
    bIds["prediction"] = (await db.admin.query(`INSERT INTO public.lab_predictions (workspace_id, predictor, subject_kind, subject_id, kind, band) VALUES ($1, 'brody', 'post', $2, 'pre', 'above') RETURNING id`, [B.ws, bIds["post"]])).rows[0].id;
  }, 90_000);
  afterAll(async () => {
    await app?.close();
    await db?.close();
  });

  const idFor = (path: string) => {
    if (path.includes("/sources/")) return bIds["source"];
    if (path.includes("/posts/")) return bIds["post"];
    if (path.includes("/ideas/")) return bIds["idea"];
    if (path.includes("/scripts/")) return bIds["script"];
    if (path.includes("/runs/")) return bIds["run"];
    if (path.includes("/tests/")) return bIds["test"];
    if (path.includes("/radar/events/")) return bIds["event"];
    if (path.includes("/predictions/")) return bIds["prediction"];
    return bIds["post"];
  };

  it("every internal route with a B id, called as A, gives 404", async () => {
    const withId = INTERNAL_ROUTES.filter((r) => r.acting && /\{id\}/.test(r.path));
    expect(withId.length).toBeGreaterThan(10);
    const bodies: Record<string, unknown> = { "/state": { state: "dismissed" }, "/void": { reason: "x" }, "/restore": { version: 1 }, "/judge/prepare": { variants: ["aaa", "bbb"] }, "/exogenous": { reason: "collab" }, "/judge/commit": { batch_id: "55555555-5555-4555-8555-555555555555", model: "m", results: [] } };
    for (const r of withId) {
      const url = r.path.replace("{id}", idFor(r.path)).replace("{kind}", "post");
      const payload = Object.entries(bodies).find(([k]) => url.endsWith(k))?.[1] ?? (r.method === "PATCH" ? { state: "closed", sections: [{ type: "hook", spoken: "x", start_pct: 0, end_pct: 100 }], base_version: 1 } : r.method === "POST" ? { action: "dismiss" } : undefined);
      const res = await app.inject({ method: r.method, url, headers: headers(A.ws, A.fos), payload: payload as never });
      expect({ route: `${r.method} ${r.path}`, status: res.statusCode }).toEqual({ route: `${r.method} ${r.path}`, status: 404 });
    }
    for (const kind of ["post", "idea", "script", "test", "event"]) {
      const id = kind === "post" ? bIds["post"] : kind === "event" ? bIds["event"] : bIds[kind];
      expect((await app.inject({ method: "GET", url: `/internal/v1/sheets/${kind}/${id}`, headers: headers(A.ws, A.fos) })).statusCode).toBe(404);
    }
  });

  it("A's lists never show B's rows", async () => {
    expect((await app.inject({ method: "GET", url: "/internal/v1/sources", headers: headers(A.ws, A.fos) })).json().items).toEqual([]);
    expect((await app.inject({ method: "GET", url: "/internal/v1/runs", headers: headers(A.ws, A.fos) })).json().items).toEqual([]);
  });

  it("a raw fos_internal query without the setting returns 0 rows", async () => {
    for (const t of ["creators", "posts", "lab_ideas", "lab_runs", "lab_predictions", "usage_outbox", "workspaces", "lab_events", "lab_radar_items"]) {
      const r = await db.internal.query(`SELECT count(*)::int AS n FROM public.${t}`);
      expect({ t, n: r.rows[0].n }).toEqual({ t, n: 0 });
    }
  });

  it("the same handle is tracked in both workspaces (per-workspace uniqueness)", async () => {
    const r = await app.inject({ method: "POST", url: "/internal/v1/sources", headers: headers(A.ws, A.fos), payload: { platform: "instagram", handle: "same_handle", kind: "tracked" } });
    expect(r.statusCode).toBe(201);
    const again = await app.inject({ method: "POST", url: "/internal/v1/sources", headers: headers(A.ws, A.fos), payload: { platform: "instagram", handle: "@same_handle", kind: "tracked" } });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe("exists");
  });

  it("workspace create is idempotent on the FounderOS id", async () => {
    const r1 = await app.inject({ method: "POST", url: "/internal/v1/workspaces", headers: headers(), payload: { fos_workspace_id: A.fos, name: "A" } });
    expect(r1.statusCode).toBe(201);
    expect(r1.json()).toEqual({ cintel_workspace_id: A.ws, created: false });
    const slug = await db.admin.query(`SELECT slug FROM public.workspaces WHERE id = $1`, [A.ws]);
    expect(slug.rows[0].slug).toBe(`fos-${A.fos}`);
  });
});
