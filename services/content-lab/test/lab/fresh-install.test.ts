import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDb, SKIP_DB } from "../db/harness";

describe.skipIf(SKIP_DB)("fresh install (M03-S02, W17) on local Postgres", () => {
  let db: Awaited<ReturnType<typeof buildDb>>;
  beforeAll(async () => {
    db = await buildDb("fos_cintel_test_fresh");
  }, 60_000);
  afterAll(async () => db?.close());

  it("leaves zero rows in workspaces, creators, posts and content_analysis", async () => {
    for (const t of ["workspaces", "creators", "posts", "content_analysis"]) {
      const r = await db.admin.query(`SELECT count(*)::int AS n FROM public.${t}`);
      expect({ t, n: r.rows[0].n }).toEqual({ t, n: 0 });
    }
  });
  it("adds the fos_internal plan", async () => {
    const r = await db.admin.query(`SELECT slug FROM public.plans WHERE slug = 'fos_internal'`);
    expect(r.rowCount).toBe(1);
  });
  it("applying the blank install twice is a no-op", async () => {
    const { readFileSync } = await import("node:fs");
    const { fosMigrations } = await import("../db/harness");
    await db.admin.query(readFileSync(fosMigrations()[0], "utf8"));
    const r = await db.admin.query(`SELECT count(*)::int AS n FROM public.plans WHERE slug = 'fos_internal'`);
    expect(r.rows[0].n).toBe(1);
  });
});
