import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { buildDb, SKIP_DB } from "../db/harness";
import { makeWorkspace } from "../db/fixtures";
import { headers, internalApp } from "./app";

describe.skipIf(SKIP_DB)("ledger immutability (M03-S14) on local Postgres", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  let app: NestFastifyApplication;
  let W: { ws: string; fos: string };
  let post: string;
  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_ledger");
    app = await internalApp({ pool: db.internal });
    W = await makeWorkspace(db.internal, "W");
    const s = await app.inject({ method: "POST", url: "/internal/v1/sources", headers: headers(W.ws, W.fos), payload: { platform: "instagram", handle: "me", kind: "owned" } });
    post = (await db.admin.query(`INSERT INTO public.posts (workspace_id, creator_id, platform, post_url, posted_at) VALUES ($1, $2, 'instagram', 'https://x.invalid/1', now()) RETURNING id`, [W.ws, s.json().id])).rows[0].id;
  }, 90_000);
  afterAll(async () => {
    await app?.close();
    await db?.close();
  });

  it("freeze once; a second freeze is 409 already_frozen", async () => {
    const p = { action: "freeze", subject_kind: "post", subject_id: post, band: "above" };
    const a = await app.inject({ method: "POST", url: "/internal/v1/predictions", headers: headers(W.ws, W.fos), payload: p });
    expect(a.statusCode).toBe(201);
    const b = await app.inject({ method: "POST", url: "/internal/v1/predictions", headers: headers(W.ws, W.fos), payload: p });
    expect(b.statusCode).toBe(409);
    expect(b.json().error.code).toBe("already_frozen");
  });

  it("UPDATE and DELETE are refused by the trigger, even for the admin role", async () => {
    await expect(db.admin.query(`UPDATE public.lab_predictions SET band = 'below'`)).rejects.toThrow(/frozen/);
    await expect(db.admin.query(`DELETE FROM public.lab_predictions`)).rejects.toThrow(/frozen/);
    await db.admin.query(`INSERT INTO public.lab_forecasts (workspace_id, kind, said) VALUES ($1, 'run_cost', '{"usd": 0.1}')`, [W.ws]);
    await expect(db.admin.query(`UPDATE public.lab_forecasts SET said = '{}'`)).rejects.toThrow(/frozen/);
  });

  it("a void needs a reason and is its own row", async () => {
    const id = (await db.admin.query(`SELECT id FROM public.lab_predictions LIMIT 1`)).rows[0].id;
    expect((await app.inject({ method: "POST", url: `/internal/v1/predictions/${id}/void`, headers: headers(W.ws, W.fos), payload: { reason: "  " } })).statusCode).toBe(400);
    const ok = await app.inject({ method: "POST", url: `/internal/v1/predictions/${id}/void`, headers: headers(W.ws, W.fos), payload: { reason: "posted by mistake" } });
    expect(ok.json()).toEqual({ prediction_id: id, voided: true });
    expect((await db.admin.query(`SELECT band FROM public.lab_predictions WHERE id = $1`, [id])).rows[0].band).toBe("above");
  });
});
