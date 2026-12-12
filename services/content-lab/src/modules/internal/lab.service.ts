import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";
import { MONEY_QUEUES, PG_BOSS_TOKEN, QUEUE_NAMES } from "../../config/constants";
import { embed, EMBEDDER } from "../lab/gen/embed";
import { commitIdeas, createIdea, prepareIdeas, type IdeaMaterial } from "../lab/gen/ideas";
import { commitJudge, commitScript, nextVersion, prepareJudge, prepareScript, ScriptError } from "../lab/gen/scripts";
import { RULEPACK_VERSION, runRules, type ScriptBody } from "../lab/gen/rules";
import { EXO_REASONS } from "../lab/measure/exogenous";
import type { LabPlatform } from "../lab/measure/types";
import { recommendAngle } from "../lab/radar/angles";
import { RADAR_KINDS, radarEnv, radarPlan, type RadarEnv, type RadarKind } from "../lab/radar/sources";
import { planSnapshots } from "../lab/snapshots/planner";
import { estimate, type PlanItem } from "../lab/spend/pricing";
import * as store from "../lab/store/lab.store";
import { measuresOf } from "../lab/view/common";
import { buildPage } from "../lab/view/pages";
import { buildAudience } from "../lab/view/audience";
import { buildAsk, buildSetup, buildSheet } from "../lab/view/sheets";
import { PAGES, SHEETS, type PageName, type SheetKind } from "../lab/view/types";
import type { LabWorld } from "../lab/view/world";
import { badRequest, conflict, LabHttpError, notFound } from "./errors";
import { isUuid, WorkspaceTx, type Tx } from "./workspace-tx";

export const RUN_KINDS = ["sync", "snapshots", "x", "radar_x", "radar_tiktok", "radar_producthunt", "transcribe", "verify"] as const;
export const COSTED_KINDS = new Set<string>(RUN_KINDS);
export const MONEY_JOBS = [
  { job: "sync", label: "Daily sync of your posts and tracked creators", cron: "0 5 * * *", line: "apify.sync", kind: "sync" },
  { job: "snapshots", label: "Fixed-age reads of your posts", cron: "*/30 * * * *", line: "apify.snapshots", kind: "snapshots" },
  { job: "x", label: "Your X posts, dense early reads", cron: "0 7-23 * * *", line: "apify.x", kind: "x" },
  { job: "transcribe", label: "Transcripts for new short-form posts", cron: "15 * * * *", line: "stt", kind: "transcribe" },
  { job: "radar.x", label: "Radar: your X watch list", cron: "0 * * * *", line: "apify.radar_x", kind: "radar_x" },
  { job: "radar.tiktok_cc", label: "Radar: TikTok Creative Center", cron: "0 9 * * *", line: "apify.radar_tiktok", kind: "radar_tiktok" },
  { job: "radar.producthunt", label: "Radar: Product Hunt", cron: "0 9 * * *", line: "apify.radar_producthunt", kind: "radar_producthunt" },
];
export const FREE_JOBS = [
  { job: "lab-measure", label: "Measures recompute", cron: "*/30 * * * *" },
  { job: "daily-report", label: "Daily brief", cron: "0 6 * * *" },
  { job: "lab-radar", label: "Radar free sources", cron: "5 * * * *" },
  { job: "lab-radar-daily", label: "Radar attention (Wikipedia)", cron: "0 7 * * *" },
  { job: "lab-ledger", label: "Ledger grading", cron: "30 3 * * *" },
  { job: "lab-housekeep", label: "Housekeeping", cron: "15 4 * * *" },
  { job: "scoring", label: "Topic scoring", cron: "*/30 * * * *" },
];

export const SourceIn = z.object({ platform: z.enum(["instagram", "tiktok", "youtube", "twitter", "linkedin", "facebook"]), handle: z.string().min(1).max(200), kind: z.enum(["owned", "tracked", "watch"]) });
export const RunIn = z.object({
  fos_run_id: z.guid(),
  line: z.string().min(1).max(60),
  kind: z.enum(RUN_KINDS),
  scope: z.record(z.string(), z.unknown()).optional(),
  reservation_id: z.guid().nullable().optional(),
  max_usd: z.number().min(0).max(100),
  credentials: z.object({ apify_token: z.string().min(8).max(400).optional() }).optional(),
});
export const PlanIn = z.object({ line: z.string().min(1), kind: z.enum(RUN_KINDS), scope: z.record(z.string(), z.unknown()).optional(), line_used_cents: z.number().optional(), line_cap_cents: z.number().optional() });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw badRequest("invalid", r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}

/** The per-run Apify key Go passes: held in memory for that run only, never stored or logged (§5.2). */
const runCredentials = new Map<string, string>();
export const takeRunToken = (runId: string): string | undefined => {
  const t = runCredentials.get(runId);
  runCredentials.delete(runId);
  return t;
};
export const runAborts = new Map<string, AbortController>();

@Injectable()
export class LabService {
  private readonly log = new Logger("LabService");

  constructor(
    readonly tx: WorkspaceTx,
    @Optional() private readonly config?: ConfigService,
    @Optional() @Inject(PG_BOSS_TOKEN) private readonly boss?: { send: (q: string, data: object, opts?: object) => Promise<string | null> },
  ) {}

  now(): string {
    return new Date().toISOString();
  }

  configured(query: Record<string, string | undefined> = {}): LabWorld["configured"] {
    const env = (k: string) => this.config?.get<string>(k) ?? process.env[k];
    return {
      // Go says when the workspace has its own Apify key in Connections (M10).
      apify: Boolean(env("APIFY_TOKEN")) || query["apify_key"] === "1",
      gemini: Boolean(env("GEMINI_API_KEY")),
      stt: Boolean(env("OPENAI_API_KEY")) || (env("LAB_STT_PROVIDER") === "gemini" && Boolean(env("GEMINI_API_KEY"))),
    };
  }

  // ---- workspaces ----
  async ensureWorkspace(fosId: string, name: string): Promise<{ cintel_workspace_id: string; created: boolean }> {
    if (!isUuid(fosId)) throw badRequest("invalid", "fos_workspace_id must be a uuid.");
    return this.tx.system(async (c) => {
      const before = await c.query<{ id: string | null }>(`SELECT public.fos_workspace_for($1::uuid) AS id`, [fosId]);
      const r = await c.query<{ id: string }>(`SELECT public.fos_ensure_workspace($1::uuid, $2) AS id`, [fosId, name]);
      return { cintel_workspace_id: r.rows[0].id, created: !before.rows[0]?.id };
    });
  }

  async deleteWorkspace(ws: string, fosId: string): Promise<void> {
    const ok = await this.tx.system(async (c) => (await c.query<{ ok: boolean }>(`SELECT public.fos_delete_workspace($1::uuid, $2::uuid) AS ok`, [ws, fosId])).rows[0].ok);
    if (!ok) throw notFound();
  }

  // ---- sources ----
  listSources(ws: string, q: { kind?: string; platform?: string; limit?: string; cursor?: string }) {
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    return this.tx.run(ws, (c) => store.listSources(c, { kind: q.kind, platform: q.platform, limit, cursor: q.cursor }));
  }
  createSource(ws: string, body: unknown) {
    const s = parse(SourceIn, body);
    return this.tx.run(ws, (c) => store.createSource(c, s));
  }
  bulkSources(ws: string, body: unknown) {
    const { text } = parse(z.object({ text: z.string().min(1).max(20_000) }), body);
    const rows = store.parseBulk(text);
    return this.tx.run(ws, async (c) => {
      const added: store.SourceRow[] = [];
      const skipped: { line: string; reason: string }[] = [];
      for (const r of rows) {
        await c.query("SAVEPOINT s");
        try {
          added.push(await store.createSource(c, r));
          await c.query("RELEASE SAVEPOINT s");
        } catch {
          await c.query("ROLLBACK TO SAVEPOINT s");
          skipped.push({ line: `${r.platform} ${r.handle}`, reason: "exists" });
        }
      }
      return { added, skipped };
    });
  }
  patchSource(ws: string, id: string, body: unknown) {
    const p = parse(z.object({ kind: z.enum(["owned", "tracked", "watch"]).optional(), paused: z.boolean().optional(), label: z.string().max(80).nullable().optional() }), body);
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, (c) => store.patchSource(c, id, p));
  }
  deleteSource(ws: string, id: string, keepPosts: boolean) {
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, (c) => store.deleteSource(c, id, keepPosts));
  }

  // ---- runs ----
  async plan(ws: string, body: unknown) {
    const p = parse(PlanIn, body);
    return this.tx.run(ws, (c) => this.planIn(c, p.line, p.kind, p.scope ?? {}, { used: p.line_used_cents, cap: p.line_cap_cents }));
  }

  private async planIn(c: Tx, line: string, kind: string, scope: Record<string, unknown>, cap: { used?: number; cap?: number }) {
    const calibRow = await c.query<{ value: { factor?: number } }>(`SELECT value FROM public.lab_priors WHERE key = $1`, [`calib:${line}`]);
    const calibration = calibRow.rows[0]?.value?.factor ?? 1;
    const sources = (await store.listSources(c, { limit: 500 })).items.filter((s) => !s.paused);
    const skipped = (await store.listSources(c, { limit: 500 })).items.filter((s) => s.paused).map((s) => ({ reason: "paused", platform: s.platform }));
    if (kind === "sync" || kind === "verify") {
      const limit = kind === "verify" ? 1 : Math.min(100, Number(scope["limit"] ?? 30) || 30);
      const byPl = new Map<LabPlatform, PlanItem>();
      for (const s of sources.filter((x) => x.kind !== "watch")) {
        const pl = s.platform as LabPlatform;
        const it = byPl.get(pl) ?? { platform: pl, items: 0, runs: 0 };
        it.items += limit;
        it.runs += 1;
        byPl.set(pl, it);
      }
      return estimate(line, kind, [...byPl.values()], { calibration, skipped });
    }
    if (kind === "snapshots" || kind === "x") {
      const owned = await c.query(`SELECT p.id, p.platform::text AS platform, p.posted_at, c.lab_paused FROM public.posts p JOIN public.creators c ON c.id = p.creator_id WHERE c.lab_kind = 'owned' AND p.posted_at > now() - interval '15 days'`);
      const reads = await c.query(`SELECT post_id, captured_at FROM public.post_metrics WHERE post_id = ANY($1::uuid[])`, [owned.rows.map((r) => r.id)]);
      const posts = owned.rows.filter((r) => (kind === "x") === (r.platform === "twitter")).map((r) => ({ id: r.id, platform: r.platform as LabPlatform, postedAt: new Date(r.posted_at).toISOString(), owned: true, paused: r.lab_paused, reads: reads.rows.filter((x) => x.post_id === r.id).map((x) => ({ capturedAt: new Date(x.captured_at).toISOString() })) }));
      const sp = planSnapshots(posts, new Date(), { usedCents: cap.used ?? 0, capCents: cap.cap ?? 1_000_000 });
      return estimate(line, kind, sp.reads.map((r) => ({ platform: r.platform, items: r.posts.length, runs: 1 })), { calibration, thinned: sp.thinned, skipped: sp.skipped });
    }
    if (kind === "transcribe") {
      const r = await c.query<{ n: number; secs: number }>(`SELECT count(*)::int AS n, coalesce(sum(coalesce(duration_seconds, 45)), 0)::float8 AS secs FROM public.posts p
         WHERE (p.transcript IS NULL OR p.transcript = '') AND p.platform::text IN ('instagram', 'youtube') AND NOT EXISTS (SELECT 1 FROM public.lab_transcripts t WHERE t.post_id = p.id)`);
      const per = Number(this.config?.get("LAB_STT_PRICE_PER_MIN_USD") ?? 0.006);
      const est = estimate(line, kind, [], { calibration, minutes: r.rows[0].secs / 60, perMinute: per, skipped: [{ reason: "tiktok_downloads_off", platform: "tiktok" }] });
      return { ...est, items: r.rows[0].n };
    }
    if ((RADAR_KINDS as readonly string[]).includes(kind)) {
      const watch = sources.filter((s) => s.kind === "watch" && s.platform === "twitter").map((s) => s.handle);
      return radarPlan(line, kind as RadarKind, { watchHandles: watch, productHuntToken: Boolean(this.radarEnv().productHuntToken), calibration });
    }
    return estimate(line, kind, [], { calibration, skipped: [{ reason: "not_built", platform: kind }] });
  }

  radarEnv(): RadarEnv {
    return radarEnv((k) => this.config?.get<string>(k) ?? process.env[k]);
  }

  async startRun(ws: string, body: unknown) {
    const r = parse(RunIn, body);
    if (COSTED_KINDS.has(r.kind) && !r.reservation_id) throw conflict("no_reservation", "A costed run needs a FounderOS spend reservation.");
    const row = await this.tx.run(ws, async (c) => {
      const est = await this.planIn(c, r.line, r.kind, r.scope ?? {}, {});
      return store.insertRun(c, { fos_run_id: r.fos_run_id, line: r.line, kind: r.kind, reservation_id: r.reservation_id ?? null, max_usd: r.max_usd, est_usd: est.est_usd.point, scope: r.scope ?? {} });
    });
    if (row.inserted && r.credentials?.apify_token) runCredentials.set(row.id, r.credentials.apify_token);
    if (row.inserted) {
      await this.boss?.send(QUEUE_NAMES.LAB_RUN, { workspace_id: ws, run_id: row.id }, { retryLimit: 0, expireInSeconds: 3600 });
    }
    return { run_id: row.id, batch_id: null, state: row.state };
  }

  async getRun(ws: string, id: string) {
    if (!isUuid(id)) throw notFound();
    const r = await this.tx.run(ws, (c) => store.getRun(c, id));
    if (!r) throw notFound();
    return progressOf(r);
  }
  async listRuns(ws: string, state?: string, limit = 50) {
    const rows = await this.tx.run(ws, (c) => store.listRuns(c, state, Math.min(200, limit)));
    return { items: rows.map(progressOf), next_cursor: null };
  }
  async stopRun(ws: string, id: string) {
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const r = await store.getRun(c, id);
      if (!r) throw notFound();
      if (r.state !== "queued" && r.state !== "running") throw conflict("not_running", "This run is not running.");
      runAborts.get(r.id)?.abort();
      await store.updateRun(c, r.id, { state: "stopped", finished: true });
      return { state: "stopped" };
    });
  }

  // ---- schedule ----
  async schedule(ws: string) {
    return this.tx.run(ws, async (c) => {
      const rows = await c.query(`SELECT job, enabled, cron FROM public.lab_schedule`);
      const get = (j: string) => rows.rows.find((r) => r.job === j);
      return {
        items: [
          ...MONEY_JOBS.map((j) => ({ job: j.job, label: j.label, cron: j.cron, money: true, enabled: true, line: j.line, scheduled_by: "founderos" })),
          ...FREE_JOBS.map((j) => ({ job: j.job, label: j.label, cron: get(j.job)?.cron ?? j.cron, money: false, enabled: get(j.job)?.enabled ?? true, line: null, scheduled_by: "fork" })),
        ],
      };
    });
  }
  async putSchedule(ws: string, job: string, body: unknown) {
    if (MONEY_JOBS.some((j) => j.job === job) || MONEY_QUEUES.includes(job)) throw conflict("scheduled_by_founderos", "Money jobs are scheduled by FounderOS, not the Lab service.");
    if (!FREE_JOBS.some((j) => j.job === job)) throw notFound();
    const p = parse(z.object({ enabled: z.boolean(), cron: z.string().regex(/^[\d*/,\- ]{9,40}$/).optional() }), body);
    return this.tx.run(ws, async (c) => {
      await c.query(`INSERT INTO public.lab_schedule (workspace_id, job, enabled, cron) VALUES (public.fos_ws(), $1, $2, $3) ON CONFLICT (workspace_id, job) DO UPDATE SET enabled = EXCLUDED.enabled, cron = coalesce(EXCLUDED.cron, public.lab_schedule.cron)`, [job, p.enabled, p.cron ?? null]);
      return { job, enabled: p.enabled, cron: p.cron ?? FREE_JOBS.find((j) => j.job === job)!.cron, money: false };
    });
  }
  /** Money jobs due now (plan only): Go reserves, then starts each run. */
  async scheduleDue(ws: string, nowIso?: string) {
    const now = nowIso ? new Date(nowIso) : new Date();
    if (Number.isNaN(now.getTime())) throw badRequest("invalid", "now is not a date.");
    return this.tx.run(ws, async (c) => {
      const out: { job: string; line: string; kind: string; plan: unknown }[] = [];
      const hasSources = (await c.query(`SELECT 1 FROM public.creators WHERE NOT lab_paused LIMIT 1`)).rowCount;
      if (!hasSources) return { items: out };
      for (const j of MONEY_JOBS) {
        if (!cronDue(j.cron, now)) continue;
        const plan = await this.planIn(c, j.line, j.kind, {}, {});
        if (plan.items > 0 || j.kind === "sync") out.push({ job: j.job, line: j.line, kind: j.kind, plan });
      }
      return { items: out };
    });
  }

  // ---- views ----
  private async world(ws: string, q: Record<string, string | undefined>): Promise<LabWorld> {
    const w = await this.tx.run(ws, (c) => store.loadWorld(c, this.now(), this.configured(q)));
    const env = this.radarEnv();
    w.radar.env = { contact: Boolean(env.contactUrl), rsshub: Boolean(env.rsshubUrl), githubToken: Boolean(env.githubToken), productHuntToken: Boolean(env.productHuntToken) };
    return w;
  }
  async page(ws: string, page: string, q: Record<string, string | undefined>) {
    if (!PAGES.includes(page as PageName)) throw notFound();
    const w = await this.world(ws, q);
    await this.attachHandoffs(ws, w);
    return buildPage(w, page as PageName, q, { studioOff: q["studio_off"] === "1" });
  }
  async audience(ws: string) {
    return buildAudience(await this.world(ws, {}));
  }
  async sheet(ws: string, kind: string, id: string, q: Record<string, string | undefined>) {
    if (!SHEETS.includes(kind as SheetKind)) throw notFound();
    if (!(kind === "test" && id === "new") && !isUuid(id)) throw notFound();
    const w = await this.world(ws, q);
    await this.attachHandoffs(ws, w);
    return buildSheet(w, kind as SheetKind, id, { studioOff: q["studio_off"] === "1", version: q["ver"] ? Number(q["ver"]) : undefined });
  }
  async ask(ws: string, q: Record<string, string | undefined>) {
    const text = (q["q"] ?? "").trim();
    if (text.length < 3 || text.length > 300) throw badRequest("invalid_q", "Ask with 3 to 300 characters.");
    return buildAsk(await this.world(ws, q), text);
  }
  async setup(ws: string, q: Record<string, string | undefined>) {
    const w = await this.world(ws, q);
    const s = await this.schedule(ws);
    w.schedule = s.items.map((x) => ({ job: x.job, label: x.label, cron: x.cron, money: x.money, enabled: x.enabled, line: x.line }));
    return buildSetup(w);
  }
  /** Go owns handoffs; the page query says which ideas are sent (`sent=<idea:studio,...>`). */
  private async attachHandoffs(_ws: string, _w: LabWorld): Promise<void> {
    return;
  }

  // ---- posts ----
  async setExo(ws: string, id: string, body: unknown) {
    const p = parse(z.object({ reason: z.enum(EXO_REASONS), note: z.string().max(300).optional() }), body);
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const r = await c.query(`SELECT c.lab_kind FROM public.posts p LEFT JOIN public.creators c ON c.id = p.creator_id WHERE p.id = $1`, [id]);
      if (!r.rows[0]) throw notFound();
      if (r.rows[0].lab_kind !== "owned") throw conflict("not_owned", "Only your own posts can be marked as pushed from outside.");
      await c.query(`UPDATE public.posts SET exo_reason = $2, exo_note = $3, exo_at = now() WHERE id = $1`, [id, p.reason, p.note ?? null]);
      return { post_id: id, exo_reason: p.reason };
    });
  }
  async clearExo(ws: string, id: string) {
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const r = await c.query(`UPDATE public.posts SET exo_reason = NULL, exo_note = NULL, exo_at = NULL WHERE id = $1`, [id]);
      if (!r.rowCount) throw notFound();
      return { post_id: id, exo_reason: null };
    });
  }

  // ---- ideas ----
  private async material(c: Tx): Promise<IdeaMaterial> {
    const w = await store.loadWorld(c, this.now(), this.configured());
    const m = measuresOf(w);
    const byFormat = new Map<string, string[]>();
    for (const p of w.posts) if (!p.owned && m.get(p.id)?.isBreakout && p.analysis?.format) byFormat.set(p.analysis.format, [...(byFormat.get(p.analysis.format) ?? []), p.id]);
    const taken = (eid: string) => [...new Set(w.coverage.filter((x) => x.eventId === eid && !x.isOwned && (x.confidence === "high" || x.confirmed)).map((x) => x.angle))];
    const { windowOf } = await import("../lab/view/common");
    return {
      clusters: [...byFormat.entries()].map(([label, ids], i) => ({ id: `c${i + 1}`, label, postIds: ids.slice(0, 6) })),
      events: w.events.filter((e) => !e.dismissed).map((e) => ({ id: e.id, name: e.name, windowState: windowOf(e, w.asOf).state, taken: taken(e.id) })),
      posts: w.posts.map((p) => ({ postId: p.id, isBreakout: Boolean(m.get(p.id)?.isBreakout), owned: p.owned, angle: w.coverage.find((x) => x.postId === p.id)?.angle ?? null, eventId: w.coverage.find((x) => x.postId === p.id)?.eventId ?? null, confirmed: w.coverage.find((x) => x.postId === p.id)?.confirmed, confidence: w.coverage.find((x) => x.postId === p.id)?.confidence, text: `${p.caption} ${p.analysis?.topics.join(" ") ?? ""}`, ratio: m.get(p.id)?.ratio ?? null })),
      recentIdeas: w.ideas.filter((i) => i.vector && Date.parse(w.asOf) - Date.parse(i.createdAt) <= 30 * 86_400_000).map((i) => ({ title: i.title, vector: i.vector as number[] })),
      exhaustedAngles: [],
      formats: [...byFormat.keys()],
    };
  }

  async ideasPrepare(ws: string, body: unknown) {
    const p = parse(z.object({ action: z.enum(["generate", "from_event"]), event_id: z.guid().optional(), angle: z.string().optional() }), body);
    return this.tx.run(ws, async (c) => {
      const m = await this.material(c);
      if (p.action === "from_event") {
        const dup = await c.query<{ id: string }>(`SELECT id FROM public.lab_ideas WHERE state = 'open' AND event_id = $1 AND angle = $2`, [p.event_id, p.angle ?? recommendAngle({ taken: m.events.find((e) => e.id === p.event_id)?.taken ?? [] }).angle]);
        if (dup.rows[0]) return { batch_id: null, calls: [], grounding_n: 0, existing: dup.rows[0].id };
      }
      const prep = prepareIdeas(m, { action: p.action, event_id: p.event_id, angle: p.angle });
      const b = await c.query<{ id: string }>(`INSERT INTO public.lab_gen_batches (workspace_id, kind, prompt_version, input) VALUES (public.fos_ws(), 'ideas', $1, $2) RETURNING id`, [prep.prompt_version, JSON.stringify({ ...p, material: m })]);
      return { batch_id: b.rows[0].id, calls: prep.calls, grounding_n: prep.grounding_n, existing: null };
    });
  }

  async ideasCommit(ws: string, body: unknown) {
    const p = parse(z.object({ batch_id: z.guid(), model: z.string().min(1).max(120), results: z.array(z.object({ round: z.number().int(), json: z.unknown() })).max(10) }), body);
    return this.tx.run(ws, async (c) => {
      const b = await c.query(`SELECT input, state, prompt_version FROM public.lab_gen_batches WHERE id = $1 FOR UPDATE`, [p.batch_id]);
      if (!b.rows[0]) throw notFound();
      if (b.rows[0].state !== "prepared") throw conflict("committed", "This batch was already committed.");
      const input = b.rows[0].input as { action: string; event_id?: string; material: IdeaMaterial };
      const r = commitIdeas(input.material, p.results.map((x) => ({ round: x.round, json: x.json })), input.action === "from_event" ? 1 : 10);
      const kept: string[] = [];
      for (const k of r.kept) {
        const i = await c.query<{ id: string }>(
          `INSERT INTO public.lab_ideas (workspace_id, batch_id, source, title, angle, event_id, hook_form, hook_trigger, vs_probability, mmr_rank, grounding_json, tension_json, prompt_version, model)
           VALUES (public.fos_ws(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
          [p.batch_id, input.action === "from_event" ? "from_event" : "generate", k.title, k.angleClass, isUuid(k.eventId) ? k.eventId : null, k.hookForm, k.trigger, k.probability, k.mmrRank, JSON.stringify(k.grounding), k.tension ? JSON.stringify(k.tension) : null, b.rows[0].prompt_version, p.model],
        );
        await c.query(`INSERT INTO public.lab_embeddings (workspace_id, subject_kind, subject_id, embedder, vector) VALUES (public.fos_ws(), 'idea', $1, $2, $3)`, [i.rows[0].id, EMBEDDER, k.vector]);
        kept.push(i.rows[0].id);
      }
      await c.query(`UPDATE public.lab_gen_batches SET state = 'committed' WHERE id = $1`, [p.batch_id]);
      return { kept, dropped: r.dropped, spread_pct: r.spread_pct, unmet: r.unmet, candidates: r.candidates };
    });
  }

  async ideaCreate(ws: string, body: unknown) {
    const p = parse(z.object({ action: z.literal("create"), title: z.string(), angle: z.string(), event_id: z.guid().nullable().optional(), notes: z.string().nullable().optional() }), body);
    return this.tx.run(ws, async (c) => {
      const m = await this.material(c);
      const g = createIdea(m, p);
      const i = await c.query<{ id: string }>(
        `INSERT INTO public.lab_ideas (workspace_id, source, title, angle, event_id, grounding_json, notes, prompt_version) VALUES (public.fos_ws(), 'create', $1, $2, $3, $4, $5, 'manual') RETURNING id`,
        [p.title.trim(), p.angle, p.event_id ?? null, JSON.stringify(g.grounding.slice(0, 3).map((x) => x.postId)), p.notes ?? null],
      );
      await c.query(`INSERT INTO public.lab_embeddings (workspace_id, subject_kind, subject_id, embedder, vector) VALUES (public.fos_ws(), 'idea', $1, $2, $3)`, [i.rows[0].id, EMBEDDER, embed(`${p.title}. ${p.angle}.`)]);
      return { idea_id: i.rows[0].id, existing: false };
    });
  }

  async ideaState(ws: string, id: string, body: unknown) {
    const p = parse(z.object({ state: z.enum(["open", "used", "dismissed"]) }), body);
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const r = await c.query(`UPDATE public.lab_ideas SET state = $2 WHERE id = $1`, [id, p.state]);
      if (!r.rowCount) throw notFound();
      return { idea_id: id, state: p.state };
    });
  }

  /** StudioHandoff (§6.10). */
  async handoff(ws: string, id: string, labUrl: string) {
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const w = await store.loadWorld(c, this.now(), this.configured());
      const i = w.ideas.find((x) => x.id === id);
      if (!i) throw notFound();
      const m = measuresOf(w);
      const script = w.scripts.find((s) => s.ideaId === id);
      const ver = script?.versions.find((v) => v.version === script.currentVersion);
      const firstPost = w.posts.find((p) => p.id === i.grounding[0]);
      const { ratioText } = await import("../lab/view/format");
      return {
        cintel_idea_id: i.id,
        title: i.title,
        angle: i.angle,
        tension: i.tension,
        hook_recs: i.hookRecs,
        format: firstPost?.analysis?.format ?? null,
        platform: script?.platform ?? firstPost?.platform ?? null,
        duration_s: script?.durationS ?? null,
        grounding: i.grounding.map((pid) => {
          const p = w.posts.find((x) => x.id === pid);
          const r = m.get(pid)?.ratio;
          return { post_url: p?.postUrl ?? null, creator: p ? (w.sources.find((s) => s.id === p.sourceId)?.handle ?? "") : "", ratio_text: r == null ? "not enough yet" : ratioText(r) };
        }),
        script: script && ver ? { script_id: script.id, version: ver.version, sections: ver.sections } : null,
        lab_url: `${labUrl}/lab/ideas?idea=${i.id}`,
      };
    });
  }

  // ---- scripts ----
  async scriptsPrepare(ws: string, body: unknown) {
    const p = parse(z.object({ idea_id: z.guid(), platform: z.string().min(2).max(20), duration_s: z.number().int(), regenerate_note: z.string().max(400).optional() }), body);
    return this.tx.run(ws, async (c) => {
      const i = await c.query(`SELECT title, angle, tension_json, grounding_json FROM public.lab_ideas WHERE id = $1`, [p.idea_id]);
      if (!i.rows[0]) throw notFound();
      const prep = prepareScript({ title: i.rows[0].title, angle: i.rows[0].angle, tension: i.rows[0].tension_json, grounding: i.rows[0].grounding_json ?? [] }, p, p.regenerate_note);
      const b = await c.query<{ id: string }>(`INSERT INTO public.lab_gen_batches (workspace_id, kind, prompt_version, input) VALUES (public.fos_ws(), 'script', $1, $2) RETURNING id`, [prep.prompt_version, JSON.stringify(p)]);
      return { draft_id: b.rows[0].id, calls: prep.calls };
    });
  }

  async scriptsCommit(ws: string, body: unknown) {
    const p = parse(z.object({ draft_id: z.guid(), model: z.string().min(1).max(120), json: z.unknown(), regenerated: z.boolean().optional() }), body);
    return this.tx.run(ws, async (c) => {
      const b = await c.query(`SELECT input, state FROM public.lab_gen_batches WHERE id = $1 AND kind = 'script' FOR UPDATE`, [p.draft_id]);
      if (!b.rows[0]) throw notFound();
      if (b.rows[0].state !== "prepared") throw conflict("committed", "This draft was already committed.");
      const input = b.rows[0].input as { idea_id: string; platform: string; duration_s: number };
      const r = commitScript(p.json, input.platform, Boolean(p.regenerated));
      if (r.regenerate) return { script_id: null, version: null, rules: r.rules, regenerate: true, regenerate_note: r.regenerateNote };
      const existing = await c.query<{ id: string; current_version: number }>(`SELECT id, current_version FROM public.lab_scripts WHERE idea_id = $1 FOR UPDATE`, [input.idea_id]);
      let scriptId = existing.rows[0]?.id;
      let version = 1;
      if (scriptId) {
        version = existing.rows[0].current_version + 1;
        await c.query(`UPDATE public.lab_scripts SET current_version = $2 WHERE id = $1`, [scriptId, version]);
      } else {
        scriptId = (await c.query<{ id: string }>(`INSERT INTO public.lab_scripts (workspace_id, idea_id, platform, duration_s) VALUES (public.fos_ws(), $1, $2, $3) RETURNING id`, [input.idea_id, input.platform, input.duration_s])).rows[0].id;
      }
      await c.query(`INSERT INTO public.lab_script_versions (script_id, workspace_id, version, sections_json, rules_json, model, created_by) VALUES ($1, public.fos_ws(), $2, $3, $4, $5, 'agent')`, [scriptId, version, JSON.stringify(r.body.sections), JSON.stringify(r.rules), p.model]);
      await c.query(`UPDATE public.lab_gen_batches SET state = 'committed' WHERE id = $1`, [p.draft_id]);
      return { script_id: scriptId, version, rules: r.rules, rules_version: RULEPACK_VERSION, regenerate: false, regenerate_note: null };
    });
  }

  async scriptPatch(ws: string, id: string, body: unknown, by = "user") {
    const p = parse(z.object({ sections: z.array(z.object({ type: z.string(), spoken: z.string().max(4000), on_screen: z.string().nullable().optional(), start_pct: z.number(), end_pct: z.number() })).min(1).max(12), base_version: z.number().int() }), body);
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const s = await c.query<{ current_version: number; platform: string }>(`SELECT current_version, platform FROM public.lab_scripts WHERE id = $1 FOR UPDATE`, [id]);
      if (!s.rows[0]) throw notFound();
      const v = nextVersion(s.rows[0].current_version, p.base_version);
      const sections = p.sections.map((x) => ({ type: x.type, spoken: x.spoken, onScreen: x.on_screen ?? undefined, startPct: x.start_pct, endPct: x.end_pct }));
      const rules = runRules({ platform: s.rows[0].platform, sections: sections as ScriptBody["sections"], loops: [], withheld: "", peakSection: null, endType: null, cta: sections.filter((x) => x.type === "cta").map((x) => x.spoken).join(" ") });
      await c.query(`INSERT INTO public.lab_script_versions (script_id, workspace_id, version, sections_json, rules_json, model, created_by) VALUES ($1, public.fos_ws(), $2, $3, $4, NULL, $5)`, [id, v, JSON.stringify(sections), JSON.stringify(rules), by]);
      await c.query(`UPDATE public.lab_scripts SET current_version = $2 WHERE id = $1`, [id, v]);
      return { version: v };
    });
  }

  async scriptRestore(ws: string, id: string, body: unknown) {
    const p = parse(z.object({ version: z.number().int().min(1) }), body);
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const s = await c.query<{ current_version: number }>(`SELECT current_version FROM public.lab_scripts WHERE id = $1 FOR UPDATE`, [id]);
      if (!s.rows[0]) throw notFound();
      const old = await c.query(`SELECT sections_json, rules_json FROM public.lab_script_versions WHERE script_id = $1 AND version = $2`, [id, p.version]);
      if (!old.rows[0]) throw notFound();
      const v = s.rows[0].current_version + 1;
      await c.query(`INSERT INTO public.lab_script_versions (script_id, workspace_id, version, sections_json, rules_json, created_by) VALUES ($1, public.fos_ws(), $2, $3, $4, 'restore')`, [id, v, JSON.stringify(old.rows[0].sections_json), JSON.stringify(old.rows[0].rules_json)]);
      await c.query(`UPDATE public.lab_scripts SET current_version = $2 WHERE id = $1`, [id, v]);
      return { version: v };
    });
  }

  async judgePrepare(ws: string, id: string, body: unknown) {
    const p = parse(z.object({ variants: z.array(z.string().min(3).max(500)).min(2).max(6) }), body);
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const s = await c.query(`SELECT 1 FROM public.lab_scripts WHERE id = $1`, [id]);
      if (!s.rowCount) throw notFound();
      const prep = prepareJudge(p.variants);
      const b = await c.query<{ id: string }>(`INSERT INTO public.lab_gen_batches (workspace_id, kind, prompt_version, input) VALUES (public.fos_ws(), 'judge', 'judge-v1', $1) RETURNING id`, [JSON.stringify({ script_id: id, variants: p.variants, pairs: prep.calls.map((x) => x.pair) })]);
      return { batch_id: b.rows[0].id, calls: prep.calls };
    });
  }

  async judgeCommit(ws: string, id: string, body: unknown) {
    const p = parse(z.object({ batch_id: z.guid(), model: z.string(), results: z.array(z.object({ round: z.number().int(), json: z.unknown() })) }), body);
    return this.tx.run(ws, async (c) => {
      const b = await c.query(`SELECT input, state FROM public.lab_gen_batches WHERE id = $1 AND kind = 'judge' FOR UPDATE`, [p.batch_id]);
      if (!b.rows[0] || b.rows[0].input.script_id !== id) throw notFound();
      if (b.rows[0].state !== "prepared") throw conflict("committed", "This judge batch was already committed.");
      const pairs = b.rows[0].input.pairs as [number, number][];
      const lean = commitJudge(b.rows[0].input.variants, p.results.map((r) => ({ pair: pairs[r.round - 1], json: r.json })).filter((x) => x.pair));
      await c.query(`UPDATE public.lab_gen_batches SET state = 'committed', input = input || $2 WHERE id = $1`, [p.batch_id, JSON.stringify({ lean })]);
      return { lean };
    });
  }

  // ---- predictions, tests, radar ----
  async predict(ws: string, body: unknown) {
    const p = parse(z.object({ action: z.enum(["freeze", "log_external"]), predictor: z.string().min(2).max(40).optional(), subject_kind: z.enum(["post", "script"]), subject_id: z.guid(), band: z.enum(["below", "normal", "above", "breakout"]), score: z.number().nullable().optional(), version: z.number().int().optional() }), body);
    const predictor = p.action === "freeze" ? "brody" : (p.predictor ?? "outside");
    return this.tx.run(ws, async (c) => {
      const ok = p.subject_kind === "post" ? await c.query(`SELECT 1 FROM public.posts WHERE id = $1`, [p.subject_id]) : await c.query(`SELECT 1 FROM public.lab_scripts WHERE id = $1`, [p.subject_id]);
      if (!ok.rowCount) throw notFound();
      const r = await c.query<{ id: string }>(
        `INSERT INTO public.lab_predictions (workspace_id, predictor, subject_kind, subject_id, kind, band, score, inputs, post_id)
         VALUES (public.fos_ws(), $1, $2, $3, 'pre', $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id`,
        [predictor, p.subject_kind, p.subject_id, p.band, p.score ?? null, JSON.stringify({ version: p.version ?? null }), p.subject_kind === "post" ? p.subject_id : null],
      );
      if (!r.rows[0]) throw conflict("already_frozen", "A prediction for this is already frozen.");
      return { prediction_id: r.rows[0].id, predictor };
    });
  }
  async voidPrediction(ws: string, id: string, body: unknown) {
    const p = parse(z.object({ reason: z.string().trim().min(1, "A reason is required.").max(300) }), body);
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const e = await c.query(`SELECT 1 FROM public.lab_predictions WHERE id = $1`, [id]);
      if (!e.rowCount) throw notFound();
      await c.query(`INSERT INTO public.lab_prediction_voids (prediction_id, workspace_id, reason) VALUES ($1, public.fos_ws(), $2) ON CONFLICT DO NOTHING`, [id, p.reason]);
      return { prediction_id: id, voided: true };
    });
  }
  async createTest(ws: string, body: unknown) {
    const p = parse(z.object({ hypothesis: z.string().min(3).max(300), arms: z.array(z.object({ label: z.string().min(1).max(40), posts: z.array(z.guid()).max(50) })).min(2).max(4) }), body);
    return this.tx.run(ws, async (c) => {
      const r = await c.query<{ id: string }>(`INSERT INTO public.lab_tests (workspace_id, hypothesis, arms_json) VALUES (public.fos_ws(), $1, $2) RETURNING id`, [p.hypothesis, JSON.stringify(p.arms)]);
      return { test_id: r.rows[0].id };
    });
  }
  async patchTest(ws: string, id: string, body: unknown) {
    const p = parse(z.object({ state: z.enum(["running", "stopped", "closed"]), verdict: z.string().max(200).optional(), hypothesis: z.string().min(3).max(300).optional() }), body);
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const r = await c.query(`UPDATE public.lab_tests SET state = $2, verdict = coalesce($3, CASE WHEN $2 = 'closed' THEN coalesce(verdict, 'Inconclusive') ELSE verdict END), hypothesis = coalesce($4, hypothesis), closed_at = CASE WHEN $2 = 'closed' THEN now() ELSE closed_at END WHERE id = $1`, [id, p.state, p.verdict ?? null, p.hypothesis ?? null]);
      if (!r.rowCount) throw notFound();
      return { test_id: id, state: p.state };
    });
  }
  async radarEvent(ws: string, id: string, body: unknown) {
    const p = parse(z.object({ action: z.enum(["dismiss", "merge", "rename"]), into: z.guid().optional(), name: z.string().min(2).max(120).optional() }), body);
    if (!isUuid(id)) throw notFound();
    return this.tx.run(ws, async (c) => {
      const e = await c.query(`SELECT 1 FROM public.lab_events WHERE id = $1`, [id]);
      if (!e.rowCount) throw notFound();
      if (p.action === "dismiss") await c.query(`UPDATE public.lab_events SET dismissed = true WHERE id = $1`, [id]);
      if (p.action === "rename") {
        if (!p.name) throw badRequest("invalid", "rename needs a name.");
        await c.query(`UPDATE public.lab_events SET name = $2 WHERE id = $1`, [id, p.name]);
      }
      if (p.action === "merge") {
        if (!p.into || p.into === id) throw badRequest("invalid", "merge needs another event id in into.");
        const t = await c.query(`SELECT 1 FROM public.lab_events WHERE id = $1`, [p.into]);
        if (!t.rowCount) throw notFound();
        await c.query(`UPDATE public.lab_event_pings SET event_id = $2 WHERE event_id = $1`, [id, p.into]);
        await c.query(`UPDATE public.lab_events SET merged_into = $2 WHERE id = $1`, [id, p.into]);
      }
      return { event_id: id, action: p.action };
    });
  }

  // ---- usage ----
  usage(ws: string, after: string | undefined, limit: string | undefined) {
    const a = Math.max(0, Number(after ?? 0) || 0);
    const l = Math.min(500, Math.max(1, Number(limit ?? 500) || 500));
    return this.tx.run(ws, (c) => store.listUsage(c, a, l));
  }
  ack(ws: string, body: unknown) {
    const p = parse(z.object({ through_id: z.number().int().min(0) }), body);
    return this.tx.run(ws, (c) => store.ackUsage(c, p.through_id));
  }

  logError(e: unknown): void {
    this.log.error((e as Error).message);
  }
}

export function progressOf(r: store.RunRow) {
  return {
    run_id: r.id,
    fos_run_id: r.fos_run_id,
    line: r.line,
    kind: r.kind,
    state: r.state,
    rows: r.progress_json?.rows ?? [],
    est_usd: r.est_usd,
    actual_usd: r.actual_usd,
    actual_source: r.actual_source,
    error: r.error,
    started_at: r.started_at ? new Date(r.started_at).toISOString() : null,
    finished_at: r.finished_at ? new Date(r.finished_at).toISOString() : null,
  };
}

/** A small 5-field cron matcher (minute hour dom month dow), UTC. */
export function cronDue(expr: string, at: Date): boolean {
  const [mi, hr, dom, mon, dow] = expr.trim().split(/\s+/);
  const match = (field: string, v: number) =>
    field.split(",").some((part) => {
      const [range, stepS] = part.split("/");
      const step = Number(stepS ?? 1);
      if (range === "*") return v % step === 0;
      const [a, b] = range.split("-").map(Number);
      return b === undefined ? (stepS ? v >= a && (v - a) % step === 0 : v === a) : v >= a && v <= b && (v - a) % step === 0;
    });
  return match(mi, at.getUTCMinutes()) && match(hr, at.getUTCHours()) && match(dom, at.getUTCDate()) && match(mon, at.getUTCMonth() + 1) && match(dow, at.getUTCDay());
}

export { LabHttpError, ScriptError };
