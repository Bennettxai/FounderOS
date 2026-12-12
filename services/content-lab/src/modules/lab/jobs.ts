import { Logger } from "@nestjs/common";
import { QUEUE_NAMES } from "../../config/constants";
import type { WorkspaceTx } from "../internal/workspace-tx";
import { pairedBootstrap } from "./ledger/grade";
import { verdictOf } from "./ledger/display";
import { computeMeasures } from "./measure/compute";
import { familyProfile, type ProfilePost } from "./playbook/profile";
import * as store from "./store/lab.store";
import { buildPage } from "./view/pages";
import type { TodayPageView } from "./view/types";

type Boss = { send: (q: string, data: object, opts?: object) => Promise<string | null> };
export const INSIGHTS_MIN_NEW = 5;

/** Every FounderOS workspace (definer function; each job then runs in its own WorkspaceTx). */
export async function workspaceIds(tx: WorkspaceTx): Promise<string[]> {
  return tx.system(async (c) => (await c.query<{ id: string }>(`SELECT public.fos_workspace_ids()::text AS id`)).rows.map((r) => r.id));
}

/** lab-measure: recompute every measure as of now; W3 sends insights after 5 or more new analyses. */
export async function recompute(tx: WorkspaceTx, boss: Boss | undefined, ws: string, asOf = new Date().toISOString()): Promise<{ measured: number; breakouts: number; insights: boolean }> {
  return tx.run(ws, async (c) => {
    const input = await store.loadMeasureInput(c);
    const r = computeMeasures({ asOf, posts: input.posts, followers: input.followers });
    await store.upsertMeasures(c, r.measures);
    for (const f of r.fits) await store.upsertPrior(c, f.key, f);
    const last = await c.query<{ value: { at?: string } }>(`SELECT value FROM public.lab_priors WHERE key = 'measure:last'`);
    const since = last.rows[0]?.value?.at ?? "1970-01-01T00:00:00Z";
    const fresh = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.content_analysis a JOIN public.posts p ON p.id = a.post_id WHERE a.analyzed_at > $1`, [since]);
    await store.upsertPrior(c, "measure:last", { at: asOf, summary: r.summary });
    const insights = fresh.rows[0].n >= INSIGHTS_MIN_NEW;
    if (insights && boss) await boss.send(QUEUE_NAMES.INSIGHTS, { workspace_id: ws, time_range: "30d" });
    if (boss) await boss.send(QUEUE_NAMES.LAB_PLAYBOOK, { workspace_id: ws });
    return { measured: r.summary.measured, breakouts: r.summary.breakouts, insights };
  });
}

/** lab-playbook: persist the case-control profile per family (lab_profiles). */
export async function persistProfiles(tx: WorkspaceTx, ws: string): Promise<number> {
  return tx.run(ws, async (c) => {
    const w = await store.loadWorld(c, new Date().toISOString(), { apify: true, gemini: true, stt: false });
    const m = new Map((w.measures ?? []).map((x) => [x.postId, x]));
    const fams = new Set(w.posts.map((p) => p.analysis?.format).filter((x): x is string => Boolean(x)));
    let rows = 0;
    await c.query(`DELETE FROM public.lab_profiles`);
    for (const f of fams) {
      const pp = (p: (typeof w.posts)[number]): ProfilePost => ({ id: p.id, family: f, isBreakout: Boolean(m.get(p.id)?.isBreakout), quadrant: m.get(p.id)?.quadrant ?? null, exo: Boolean(p.exoReason) || Boolean(m.get(p.id)?.exoAuto), features: p.analysis?.features ?? {} });
      const inF = w.posts.filter((p) => p.analysis?.format === f && !p.owned);
      const prof = familyProfile(f, inF.filter((p) => m.get(p.id)?.isBreakout).map(pp), inF.filter((p) => m.get(p.id) && !m.get(p.id)!.isBreakout).map(pp));
      for (const r of prof.rows) {
        await c.query(`INSERT INTO public.lab_profiles (workspace_id, family, feature, value, cases, controls, lift, lo, hi, confirmed) VALUES (public.fos_ws(), $1, $2, $3, $4, $5, $6, $7, $8, $9)`, [f, r.feature, r.value, r.cases, r.controls, r.lift, r.lo, r.hi, r.confirmed]);
        rows++;
      }
    }
    return rows;
  });
}

/** lab-ledger: grade predictions at 7 days against creator_median and write the live evals. */
export async function gradeLedger(tx: WorkspaceTx, ws: string): Promise<number> {
  return tx.run(ws, async (c) => {
    const r = await c.query(
      `SELECT p.predictor, p.band, m.ratio::float8 AS ratio FROM public.lab_predictions p JOIN public.posts po ON po.id = p.post_id JOIN public.lab_measures m ON m.post_id = p.post_id
        WHERE NOT EXISTS (SELECT 1 FROM public.lab_prediction_voids v WHERE v.prediction_id = p.id) AND po.posted_at <= now() - interval '7 days' AND p.frozen_at <= po.posted_at AND m.ratio IS NOT NULL
          AND p.frozen_at > now() - interval '12 weeks'`,
    );
    const landed = (x: number) => (x < 0.67 ? "below" : x < 1.5 ? "normal" : x < 3 ? "above" : "breakout");
    const byPred = new Map<string, { hit: boolean; base: boolean }[]>();
    for (const row of r.rows) byPred.set(row.predictor, [...(byPred.get(row.predictor) ?? []), { hit: landed(row.ratio) === row.band, base: landed(row.ratio) === "normal" }]);
    let n = 0;
    for (const [pred, xs] of byPred) {
      const b = xs.length ? pairedBootstrap(xs.map((x) => x.hit), xs.map((x) => x.base)) : null;
      const hit = xs.filter((x) => x.hit).length / Math.max(1, xs.length);
      await c.query(`INSERT INTO public.lab_evals (workspace_id, predictor, scope, "window", metric, value, lo, hi, n, verdict) VALUES (public.fos_ws(), $1, 'live', '12w', 'hit_rate', $2, $3, $4, $5, $6)`, [pred, hit, b?.lo ?? null, b?.hi ?? null, xs.length, verdictOf(xs.length, b?.lo ?? null, b?.hi ?? null)]);
      n++;
    }
    return n;
  });
}

/** daily-report under FOS_MODE: a deterministic brief (free, no model) into lab_brief. */
export async function writeBrief(tx: WorkspaceTx, ws: string, asOf = new Date().toISOString()): Promise<string[]> {
  return tx.run(ws, async (c) => {
    const w = await store.loadWorld(c, asOf, { apify: true, gemini: true, stt: false });
    const t = buildPage(w, "today") as TodayPageView;
    const lines = [
      `Your posts against your normal: ${t.hero_a.value.text}${t.hero_a.delta ? ` (${t.hero_a.delta.text} on the period before)` : ""}.`,
      `Breakouts in your niche this week: ${t.hero_b.value.text} ${t.hero_b.sub}.`,
      t.window ? `${t.window.name}: window ${t.window.state}, closes in ${t.window.closes_in}. ${t.window.angle_copy}` : "No launch window is open.",
    ];
    await c.query(`INSERT INTO public.lab_brief (workspace_id, day, body_json) VALUES (public.fos_ws(), $1::date, $2) ON CONFLICT (workspace_id, day) DO UPDATE SET body_json = EXCLUDED.body_json`, [asOf.slice(0, 10), JSON.stringify({ lines })]);
    return lines;
  });
}

/** lab-housekeep: acked outbox rows older than 30 days go. */
export async function housekeep(tx: WorkspaceTx, ws: string): Promise<number> {
  return tx.run(ws, async (c) => (await c.query(`DELETE FROM public.usage_outbox WHERE acked_at IS NOT NULL AND created_at < now() - interval '30 days'`)).rowCount ?? 0);
}

/** lab-analysis-sweep: stragglers older than 30 min, only inside a run that reserved them. */
export async function sweepAnalysis(tx: WorkspaceTx, boss: Boss | undefined, ws: string): Promise<number> {
  if (!boss) return 0;
  return tx.run(ws, async (c) => {
    const run = await c.query<{ id: string }>(`SELECT id FROM public.lab_runs WHERE state IN ('running', 'done') AND reservation_id IS NOT NULL AND coalesce(finished_at, now()) > now() - interval '24 hours' ORDER BY created_at DESC LIMIT 1`);
    if (!run.rows[0]) return 0;
    const ids = await store.postsWithoutAnalysis(c, new Date(Date.now() - 30 * 60_000).toISOString());
    for (let i = 0; i < ids.length; i += 25) await boss.send(QUEUE_NAMES.ANALYSIS, { workspace_id: ws, run_id: run.rows[0].id, post_ids: ids.slice(i, i + 25) });
    return ids.length;
  });
}

export const jobLog = new Logger("LabJobs");
