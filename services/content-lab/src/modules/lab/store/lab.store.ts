import type { Tx } from "../../internal/workspace-tx";
import { conflict, notFound } from "../../internal/errors";
import type { LabMeasure } from "../measure/compute";
import type { LabPlatform, MetricRead } from "../measure/types";
import type { LabWorld, WorldPost } from "../view/world";
import { emptyWorld } from "../view/world";

/** SQL for the Lab (M03 §4.2). Every function runs inside WorkspaceTx, so RLS scopes it. */

export const PLATFORMS: LabPlatform[] = ["instagram", "tiktok", "youtube", "twitter", "linkedin", "facebook"];
export type SourceRow = { id: string; platform: string; handle: string; kind: string; paused: boolean; label: string | null; follower_count: number | null; posts: number; created_at: string };

const wsOf = async (tx: Tx): Promise<string> => (await tx.query<{ ws: string }>("SELECT public.fos_ws()::text AS ws")).rows[0].ws;

export async function listSources(tx: Tx, q: { kind?: string; platform?: string; limit: number; cursor?: string }): Promise<{ items: SourceRow[]; next_cursor: string | null }> {
  const off = Number(q.cursor ?? 0) || 0;
  const r = await tx.query<SourceRow>(
    `SELECT c.id, c.platform::text, c.handle, c.lab_kind AS kind, c.lab_paused AS paused, c.lab_label AS label, c.follower_count,
            (SELECT count(*)::int FROM public.posts p WHERE p.creator_id = c.id) AS posts, c.created_at
       FROM public.creators c
      WHERE ($1::text IS NULL OR c.lab_kind = $1) AND ($2::text IS NULL OR c.platform::text = $2)
      ORDER BY c.created_at, c.id OFFSET $3 LIMIT $4`,
    [q.kind ?? null, q.platform ?? null, off, q.limit + 1],
  );
  const items = r.rows.slice(0, q.limit);
  return { items, next_cursor: r.rows.length > q.limit ? String(off + q.limit) : null };
}

export function cleanHandle(h: string): string {
  return h.trim().replace(/^https?:\/\/(www\.)?[^/]+\//, "").replace(/^@/, "").replace(/\/.*$/, "").toLowerCase();
}

export async function createSource(tx: Tx, s: { platform: string; handle: string; kind: string }): Promise<SourceRow> {
  const ws = await wsOf(tx);
  const handle = cleanHandle(s.handle);
  const r = await tx.query<{ id: string }>(
    `INSERT INTO public.creators (workspace_id, name, handle, platform, lab_kind) VALUES ($1, $2, $2, $3::public.platform_type, $4)
     ON CONFLICT (workspace_id, handle, platform) DO NOTHING RETURNING id`,
    [ws, handle, s.platform, s.kind],
  );
  if (!r.rows[0]) throw conflict("exists", `${handle} on ${s.platform} is already a source.`);
  return (await getSource(tx, r.rows[0].id))!;
}

export async function getSource(tx: Tx, id: string): Promise<SourceRow | null> {
  const r = await tx.query<SourceRow>(
    `SELECT c.id, c.platform::text, c.handle, c.lab_kind AS kind, c.lab_paused AS paused, c.lab_label AS label, c.follower_count,
            (SELECT count(*)::int FROM public.posts p WHERE p.creator_id = c.id) AS posts, c.created_at FROM public.creators c WHERE c.id = $1`,
    [id],
  );
  return r.rows[0] ?? null;
}

/** Bulk paste: one source per line, "platform handle [kind]" or a profile URL. */
export function parseBulk(text: string): { platform: string; handle: string; kind: string }[] {
  const out: { platform: string; handle: string; kind: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const url = line.match(/^https?:\/\/(?:www\.)?(instagram|tiktok|youtube|x|twitter|linkedin|facebook)\.com\/(?:in\/)?@?([^/?\s]+)/i);
    if (url) {
      const pl = url[1].toLowerCase() === "x" ? "twitter" : url[1].toLowerCase();
      out.push({ platform: pl, handle: cleanHandle(url[2]), kind: "tracked" });
      continue;
    }
    const [pl, h, k] = line.split(/[\s,]+/);
    const platform = pl?.toLowerCase() === "x" ? "twitter" : pl?.toLowerCase();
    if (platform && h && PLATFORMS.includes(platform as LabPlatform)) out.push({ platform, handle: cleanHandle(h), kind: ["owned", "tracked", "watch"].includes(k ?? "") ? k : "tracked" });
  }
  return out;
}

export async function patchSource(tx: Tx, id: string, p: { kind?: string; paused?: boolean; label?: string | null }): Promise<SourceRow> {
  const r = await tx.query(
    `UPDATE public.creators SET lab_kind = coalesce($2, lab_kind), lab_paused = coalesce($3, lab_paused), lab_label = CASE WHEN $4::boolean THEN $5 ELSE lab_label END, updated_at = now() WHERE id = $1`,
    [id, p.kind ?? null, p.paused ?? null, p.label !== undefined, p.label ?? null],
  );
  if (!r.rowCount) throw notFound();
  return (await getSource(tx, id))!;
}

export async function deleteSource(tx: Tx, id: string, keepPosts: boolean): Promise<{ handle: string; posts: number }> {
  const s = await getSource(tx, id);
  if (!s) throw notFound();
  if (keepPosts) await tx.query(`UPDATE public.posts SET creator_id = NULL WHERE creator_id = $1`, [id]);
  else await tx.query(`DELETE FROM public.posts WHERE creator_id = $1`, [id]);
  await tx.query(`DELETE FROM public.creators WHERE id = $1`, [id]);
  return { handle: s.handle, posts: s.posts };
}

// ---- posts, metrics, snapshots (written by every read, W12) ----

export type UpsertPost = {
  creatorId: string;
  platform: string;
  postUrl: string;
  externalId: string | null;
  caption: string;
  contentType: string | null;
  postedAt: string | null;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  durationS: number | null;
  transcript: string | null;
  metrics: MetricRead;
  readKind: "sync" | "snapshot" | "single";
  targetAgeH?: number | null;
};

const CT = ["video", "short", "reel", "post", "carousel", "story", "live", "image", "text", "thread", "article"];

/** Upserts a post (per-workspace post_url, W11) and appends one post_metrics row. */
export async function upsertPostRead(tx: Tx, p: UpsertPost): Promise<{ id: string; isNew: boolean }> {
  const ws = await wsOf(tx);
  const ct = p.contentType && CT.includes(p.contentType) ? p.contentType : null;
  const r = await tx.query<{ id: string; inserted: boolean }>(
    `INSERT INTO public.posts (workspace_id, creator_id, platform, post_url, external_id, caption, content_type, thumbnail_url, media_url,
                               duration_seconds, posted_at, scraped_at, transcript, views, likes, comments, shares, saves)
     VALUES ($1, $2, $3::public.platform_type, $4, $5, $6, $7::public.content_type, $8, $9, $10, $11, now(), nullif($12, ''),
             coalesce($13, 0), coalesce($14, 0), coalesce($15, 0), coalesce($16, 0), $17)
     ON CONFLICT (workspace_id, post_url) DO UPDATE SET caption = EXCLUDED.caption, scraped_at = now(),
       views = coalesce($13, public.posts.views), likes = coalesce($14, public.posts.likes), comments = coalesce($15, public.posts.comments),
       shares = coalesce($16, public.posts.shares), saves = $17, transcript = coalesce(public.posts.transcript, EXCLUDED.transcript)
     RETURNING id, (xmax = 0) AS inserted`,
    [ws, p.creatorId, p.platform, p.postUrl, p.externalId, p.caption, ct, p.thumbnailUrl, p.mediaUrl, p.durationS, p.postedAt, p.transcript ?? "", p.metrics.views, p.metrics.likes, p.metrics.comments, p.metrics.shares, p.metrics.saves],
  );
  const id = r.rows[0].id;
  await tx.query(
    `INSERT INTO public.post_metrics (workspace_id, post_id, captured_at, age_h, target_age_h, read_kind, views, likes, comments, shares, saves, quotes)
     VALUES ($1, $2, $3, CASE WHEN $4::timestamptz IS NULL THEN NULL ELSE extract(epoch FROM ($3::timestamptz - $4::timestamptz)) / 3600 END, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [ws, id, p.metrics.capturedAt, p.postedAt, p.targetAgeH ?? null, p.readKind, p.metrics.views, p.metrics.likes, p.metrics.comments, p.metrics.shares, p.metrics.saves, p.metrics.quotes ?? null],
  );
  return { id, isNew: r.rows[0].inserted };
}

/** W12: the follower count is snapshotted before CINTEL's overwrite. */
export async function snapshotCreator(tx: Tx, creatorId: string, at: string, f: { followers: number | null; following: number | null; totalPosts: number | null }): Promise<void> {
  const ws = await wsOf(tx);
  await tx.query(`INSERT INTO public.creator_snapshots (workspace_id, creator_id, captured_at, followers, following, total_posts) VALUES ($1, $2, $3, $4, $5, $6)`, [ws, creatorId, at, f.followers, f.following, f.totalPosts]);
  await tx.query(`UPDATE public.creators SET follower_count = coalesce($2, follower_count), following_count = coalesce($3, following_count), total_posts = coalesce($4, total_posts), updated_at = now() WHERE id = $1`, [creatorId, f.followers, f.following, f.totalPosts]);
}

export async function postsWithoutAnalysis(tx: Tx, since?: string): Promise<string[]> {
  const r = await tx.query<{ id: string }>(
    `SELECT p.id FROM public.posts p WHERE NOT EXISTS (SELECT 1 FROM public.content_analysis a WHERE a.post_id = p.id)
       AND ($1::timestamptz IS NULL OR p.created_at <= $1) ORDER BY p.created_at`,
    [since ?? null],
  );
  return r.rows.map((x) => x.id);
}

// ---- outbox (§6.8) ----

export type OutboxRow = { run_id: string | null; kind: "apify" | "llm" | "stt"; provider: string; model?: string | null; quantity: number; unit: string; cost_usd: number | null; tokens_in?: number | null; tokens_out?: number | null; provider_ref: string | null };

export async function writeOutbox(tx: Tx, o: OutboxRow): Promise<number> {
  const ws = await wsOf(tx);
  const r = await tx.query<{ id: string }>(
    `INSERT INTO public.usage_outbox (workspace_id, run_id, kind, provider, model, quantity, unit, cost_usd, tokens_in, tokens_out, provider_ref)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [ws, o.run_id, o.kind, o.provider, o.model ?? null, o.quantity, o.unit, o.cost_usd, o.tokens_in ?? null, o.tokens_out ?? null, o.provider_ref],
  );
  return Number(r.rows[0].id);
}

export async function listUsage(tx: Tx, after: number, limit: number) {
  const r = await tx.query(
    `SELECT id::bigint AS id, run_id, kind, provider, model, quantity::float8 AS quantity, unit, cost_usd::float8 AS cost_usd, tokens_in::bigint AS tokens_in,
            tokens_out::bigint AS tokens_out, provider_ref, created_at FROM public.usage_outbox WHERE id > $1 ORDER BY id LIMIT $2`,
    [after, limit],
  );
  const items = r.rows.map((x) => ({ ...x, id: Number(x.id), tokens_in: x.tokens_in === null ? null : Number(x.tokens_in), tokens_out: x.tokens_out === null ? null : Number(x.tokens_out), created_at: new Date(x.created_at).toISOString() }));
  return { items, last_id: items.length ? items[items.length - 1].id : after };
}

export async function ackUsage(tx: Tx, through: number): Promise<number> {
  const r = await tx.query(`UPDATE public.usage_outbox SET acked_at = now() WHERE id <= $1 AND acked_at IS NULL`, [through]);
  return r.rowCount ?? 0;
}

// ---- runs ----

export type RunRow = {
  id: string; fos_run_id: string; line: string; kind: string; reservation_id: string | null; max_usd: number; state: string;
  progress_json: { rows: { kind: string; platform: string; state: string; done: number; total: number; cost_usd: number | null }[] };
  scope_json: Record<string, unknown>; est_usd: number | null; actual_usd: number | null; actual_source: string | null; error: string | null;
  started_at: string | null; finished_at: string | null; created_at: string;
};

const RUN_COLS = `id, fos_run_id, line, kind, reservation_id, max_usd::float8 AS max_usd, state, progress_json, scope_json, est_usd::float8 AS est_usd,
  actual_usd::float8 AS actual_usd, actual_source, error, started_at, finished_at, created_at`;

export async function insertRun(tx: Tx, r: { fos_run_id: string; line: string; kind: string; reservation_id: string | null; max_usd: number; est_usd: number | null; scope: Record<string, unknown> }): Promise<RunRow & { inserted: boolean }> {
  const ws = await wsOf(tx);
  const q = await tx.query<RunRow>(
    `INSERT INTO public.lab_runs (workspace_id, fos_run_id, line, kind, reservation_id, max_usd, est_usd, scope_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (workspace_id, fos_run_id) DO NOTHING RETURNING ${RUN_COLS}`,
    [ws, r.fos_run_id, r.line, r.kind, r.reservation_id, r.max_usd, r.est_usd, r.scope],
  );
  if (q.rows[0]) return { ...q.rows[0], inserted: true };
  const e = await tx.query<RunRow>(`SELECT ${RUN_COLS} FROM public.lab_runs WHERE fos_run_id = $1`, [r.fos_run_id]);
  return { ...e.rows[0], inserted: false };
}

export async function getRun(tx: Tx, id: string): Promise<RunRow | null> {
  const r = await tx.query<RunRow>(`SELECT ${RUN_COLS} FROM public.lab_runs WHERE id = $1 OR fos_run_id = $1`, [id]);
  return r.rows[0] ?? null;
}

export async function listRuns(tx: Tx, state: string | undefined, limit: number): Promise<RunRow[]> {
  return (await tx.query<RunRow>(`SELECT ${RUN_COLS} FROM public.lab_runs WHERE ($1::text IS NULL OR state = $1) ORDER BY created_at DESC LIMIT $2`, [state ?? null, limit])).rows;
}

export async function updateRun(tx: Tx, id: string, p: Partial<{ state: string; progress: RunRow["progress_json"]; actual_usd: number | null; actual_source: string; error: string | null; apify_run_id: string; started: boolean; finished: boolean }>): Promise<void> {
  await tx.query(
    `UPDATE public.lab_runs SET state = coalesce($2, state), progress_json = coalesce($3, progress_json),
       actual_usd = CASE WHEN $4::boolean THEN $5 ELSE actual_usd END, actual_source = coalesce($6, actual_source), error = coalesce($7, error),
       apify_run_ids = CASE WHEN $8::text IS NULL THEN apify_run_ids ELSE array_append(apify_run_ids, $8) END,
       started_at = CASE WHEN $9 THEN coalesce(started_at, now()) ELSE started_at END, finished_at = CASE WHEN $10 THEN now() ELSE finished_at END
     WHERE id = $1`,
    [id, p.state ?? null, p.progress ? JSON.stringify(p.progress) : null, p.actual_usd !== undefined, p.actual_usd ?? null, p.actual_source ?? null, p.error ?? null, p.apify_run_id ?? null, Boolean(p.started), Boolean(p.finished)],
  );
}

// ---- measures ----

export async function loadMeasureInput(tx: Tx) {
  const posts = await tx.query(
    `SELECT p.id, p.creator_id, p.platform::text AS platform, p.content_type::text AS content_type, p.posted_at, p.exo_reason, coalesce(c.lab_kind = 'owned', false) AS owned
       FROM public.posts p LEFT JOIN public.creators c ON c.id = p.creator_id WHERE p.posted_at IS NOT NULL`,
  );
  const reads = await tx.query(`SELECT post_id, captured_at, views, likes, comments, shares, saves, quotes FROM public.post_metrics ORDER BY captured_at`);
  const snaps = await tx.query(`SELECT creator_id, captured_at, followers FROM public.creator_snapshots WHERE followers IS NOT NULL`);
  const byPost = new Map<string, MetricRead[]>();
  for (const r of reads.rows) {
    const n = (v: unknown) => (v === null ? null : Number(v));
    byPost.set(r.post_id, [...(byPost.get(r.post_id) ?? []), { capturedAt: new Date(r.captured_at).toISOString(), views: n(r.views), likes: n(r.likes), comments: n(r.comments), shares: n(r.shares), saves: n(r.saves), quotes: n(r.quotes) }]);
  }
  const followers = new Map<string, { capturedAt: string; followers: number }[]>();
  for (const s of snaps.rows) followers.set(s.creator_id, [...(followers.get(s.creator_id) ?? []), { capturedAt: new Date(s.captured_at).toISOString(), followers: Number(s.followers) }]);
  return {
    posts: posts.rows.map((p) => ({ id: p.id, sourceId: p.creator_id ?? "none", platform: p.platform as LabPlatform, contentType: p.content_type, postedAt: new Date(p.posted_at).toISOString(), owned: p.owned, exoReason: p.exo_reason, reads: byPost.get(p.id) ?? [] })),
    followers,
  };
}

export async function upsertMeasures(tx: Tx, ms: readonly LabMeasure[]): Promise<void> {
  const ws = await wsOf(tx);
  for (const m of ms) {
    await tx.query(
      `INSERT INTO public.lab_measures (post_id, workspace_id, measure_version, judge_age_h, ratio, ratio_lo, ratio_hi, robust_z, confidence, baseline_source, baseline_n,
         volatility, volatility_class, max_over_median, niche_ratio, niche_n, dual_high, is_breakout, depth, shares_per_view, saves_per_view, trajectory_class, exo_auto, quadrant, basis, ages_json, computed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
       ON CONFLICT (post_id) DO UPDATE SET measure_version = EXCLUDED.measure_version, judge_age_h = EXCLUDED.judge_age_h, ratio = EXCLUDED.ratio, ratio_lo = EXCLUDED.ratio_lo,
         ratio_hi = EXCLUDED.ratio_hi, robust_z = EXCLUDED.robust_z, confidence = EXCLUDED.confidence, baseline_source = EXCLUDED.baseline_source, baseline_n = EXCLUDED.baseline_n,
         volatility = EXCLUDED.volatility, volatility_class = EXCLUDED.volatility_class, max_over_median = EXCLUDED.max_over_median, niche_ratio = EXCLUDED.niche_ratio, niche_n = EXCLUDED.niche_n,
         dual_high = EXCLUDED.dual_high, is_breakout = EXCLUDED.is_breakout, depth = EXCLUDED.depth, shares_per_view = EXCLUDED.shares_per_view, saves_per_view = EXCLUDED.saves_per_view,
         trajectory_class = EXCLUDED.trajectory_class, exo_auto = EXCLUDED.exo_auto, quadrant = EXCLUDED.quadrant, basis = EXCLUDED.basis, ages_json = EXCLUDED.ages_json, computed_at = EXCLUDED.computed_at`,
      [m.postId, ws, m.measureVersion, m.judgeAgeH, m.ratio, m.ratioLo, m.ratioHi, m.robustZ, m.confidence, m.baselineSource, m.baselineN, m.volatility, m.volatilityClass, m.maxOverMedian, m.nicheRatio, m.nicheN, m.dualHigh, m.isBreakout, m.depth, m.sharesPerView, m.savesPerView, m.trajectoryClass, m.exoAuto, m.quadrant, m.basis, JSON.stringify(m.ages), m.computedAt],
    );
  }
}

export async function upsertPrior(tx: Tx, key: string, value: unknown): Promise<void> {
  const ws = await wsOf(tx);
  await tx.query(`INSERT INTO public.lab_priors (workspace_id, key, value, fit_at) VALUES ($1, $2, $3, now()) ON CONFLICT (workspace_id, key) DO UPDATE SET value = EXCLUDED.value, fit_at = now()`, [ws, key, JSON.stringify(value)]);
}

// ---- the world for views ----

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function loadWorld(tx: Tx, asOf: string, configured: LabWorld["configured"]): Promise<LabWorld> {
  const w = emptyWorld(asOf, configured);
  const src = await tx.query(`SELECT id, platform::text AS platform, handle, lab_kind, lab_paused, lab_label FROM public.creators ORDER BY created_at`);
  const snaps = await tx.query(`SELECT creator_id, captured_at, followers FROM public.creator_snapshots WHERE followers IS NOT NULL ORDER BY captured_at`);
  w.sources = src.rows.map((s) => ({ id: s.id, platform: s.platform, handle: s.handle, kind: s.lab_kind, paused: s.lab_paused, label: s.lab_label, followers: snaps.rows.filter((x) => x.creator_id === s.id).map((x) => ({ capturedAt: new Date(x.captured_at).toISOString(), followers: Number(x.followers) })) }));
  const kinds = new Map(w.sources.map((s) => [s.id, s.kind]));
  const posts = await tx.query(
    `SELECT p.id, p.creator_id, p.platform::text AS platform, p.content_type::text AS content_type, p.posted_at, p.caption, p.thumbnail_url, p.post_url, p.exo_reason, p.exo_note,
            a.format, a.hook_form, a.topics, a.beats_json, a.word_count, p.duration_seconds
       FROM public.posts p LEFT JOIN public.content_analysis a ON a.post_id = p.id WHERE p.posted_at IS NOT NULL AND p.posted_at <= $1`,
    [asOf],
  );
  const reads = await tx.query(`SELECT post_id, captured_at, views, likes, comments, shares, saves, quotes FROM public.post_metrics WHERE captured_at <= $1 ORDER BY captured_at`, [asOf]);
  const byPost = new Map<string, MetricRead[]>();
  for (const r of reads.rows) byPost.set(r.post_id, [...(byPost.get(r.post_id) ?? []), { capturedAt: new Date(r.captured_at).toISOString(), views: num(r.views), likes: num(r.likes), comments: num(r.comments), shares: num(r.shares), saves: num(r.saves), quotes: num(r.quotes) }]);
  w.posts = posts.rows.map((p): WorldPost => ({
    id: p.id, sourceId: p.creator_id ?? "none", platform: p.platform, contentType: p.content_type, postedAt: new Date(p.posted_at).toISOString(), caption: p.caption ?? "",
    thumbUrl: p.thumbnail_url, postUrl: p.post_url, owned: kinds.get(p.creator_id) === "owned", exoReason: p.exo_reason, exoNote: p.exo_note, reads: byPost.get(p.id) ?? [],
    analysis: p.format || p.hook_form || p.topics ? { format: p.format, hookForm: p.hook_form, topics: Array.isArray(p.topics) ? p.topics.map(String) : [], beats: Array.isArray(p.beats_json) ? p.beats_json : null,
      wpm: p.word_count && p.duration_seconds ? (60 * p.word_count) / p.duration_seconds : null, durationS: p.duration_seconds, features: { hook_form: p.hook_form } } : null,
  }));
  const ms = await tx.query(`SELECT * FROM public.lab_measures`);
  w.measures = ms.rows.map((m) => ({
    postId: m.post_id, measureVersion: m.measure_version, judgeAgeH: num(m.judge_age_h), ratio: num(m.ratio), ratioLo: num(m.ratio_lo), ratioHi: num(m.ratio_hi), robustZ: num(m.robust_z),
    confidence: m.confidence, baselineSource: m.baseline_source, baselineN: m.baseline_n, volatility: num(m.volatility), volatilityClass: m.volatility_class, maxOverMedian: num(m.max_over_median),
    nicheRatio: num(m.niche_ratio), nicheN: m.niche_n, dualHigh: m.dual_high, isBreakout: m.is_breakout, depth: num(m.depth), sharesPerView: num(m.shares_per_view), savesPerView: num(m.saves_per_view),
    trajectoryClass: m.trajectory_class, exoAuto: m.exo_auto, quadrant: m.quadrant, basis: m.basis, ages: m.ages_json, computedAt: new Date(m.computed_at).toISOString(),
  }));
  w.ageMatched = w.measures.some((m) => m.baselineSource !== null) || w.measures.length === 0;
  const ev = await tx.query(`SELECT * FROM public.lab_events WHERE merged_into IS NULL AND status IN ('candidate', 'confirmed')`);
  const activeTracked = w.sources.filter((s) => s.kind === "tracked" && !s.paused).length;
  const cov = await tx.query(`SELECT event_id, post_id, angle, is_breakout, is_owned, confidence, confirmed FROM public.lab_event_coverage`);
  w.coverage = cov.rows.map((c) => ({ eventId: c.event_id, postId: c.post_id, angle: c.angle, isBreakout: c.is_breakout, isOwned: c.is_owned, confidence: c.confidence, confirmed: c.confirmed }));
  w.events = ev.rows.map((e) => ({ id: e.id, name: e.name, klass: e.class, novelty: e.novelty, opensAt: new Date(e.wave_started_at ?? e.t0 ?? e.window_opens_at ?? e.first_seen_at).toISOString(), firstSeenAt: new Date(e.first_seen_at).toISOString(), activeTracked, coveredCreators: new Set(w.coverage.filter((c) => c.eventId === e.id && !c.isOwned).map((c) => w.posts.find((p) => p.id === c.postId)?.sourceId)).size, dismissed: e.dismissed, status: e.status === "candidate" ? "candidate" : "confirmed" }));
  const radarStatus = await tx.query(`SELECT value FROM public.lab_priors WHERE key = 'radar:status'`);
  w.radar.status = radarStatus.rows[0]?.value ?? {};
  w.radar.watchHandles = w.sources.filter((s) => s.kind === "watch" && s.platform === "twitter" && !s.paused).length;
  const pings = await tx.query(`SELECT event_id, source, at FROM public.lab_event_pings`);
  w.pings = pings.rows.map((p) => ({ eventId: p.event_id, source: p.source, at: new Date(p.at).toISOString() }));
  const pv = await tx.query(`SELECT DISTINCT ON (subject_id) subject_id, vector FROM public.lab_embeddings WHERE subject_kind = 'post' ORDER BY subject_id, created_at DESC`);
  w.postVectors = Object.fromEntries(pv.rows.map((r) => [r.subject_id, (r.vector as unknown[]).map(Number)]));
  const ideas = await tx.query(`SELECT i.*, e.vector FROM public.lab_ideas i LEFT JOIN public.lab_embeddings e ON e.subject_kind = 'idea' AND e.subject_id = i.id ORDER BY i.created_at DESC`);
  w.ideas = ideas.rows.map((i) => ({ id: i.id, title: i.title, angle: i.angle, eventId: i.event_id, hookForm: i.hook_form, trigger: i.hook_trigger, state: i.state, grounding: i.grounding_json ?? [], tension: i.tension_json, hookRecs: i.hook_recs ?? [], variants: i.variants ?? [], notes: i.notes, createdAt: new Date(i.created_at).toISOString(), vector: i.vector ? i.vector.map(Number) : null, studioIdeaId: null }));
  const scripts = await tx.query(`SELECT * FROM public.lab_scripts`);
  const versions = await tx.query(`SELECT * FROM public.lab_script_versions ORDER BY version`);
  w.scripts = scripts.rows.map((s) => ({ id: s.id, ideaId: s.idea_id, platform: s.platform, durationS: s.duration_s, currentVersion: s.current_version, judge: [],
    versions: versions.rows.filter((v) => v.script_id === s.id).map((v) => ({ version: v.version, sections: v.sections_json, rules: v.rules_json, model: v.model, createdBy: v.created_by, createdAt: new Date(v.created_at).toISOString() })) }));
  const preds = await tx.query(`SELECT p.*, (v.prediction_id IS NOT NULL) AS voided FROM public.lab_predictions p LEFT JOIN public.lab_prediction_voids v ON v.prediction_id = p.id`);
  w.predictions = preds.rows.map((p) => ({ id: p.id, predictor: p.predictor, subjectKind: p.subject_kind, subjectId: p.subject_id, band: p.band, score: num(p.score), frozenAt: new Date(p.frozen_at).toISOString(), voided: p.voided, postId: p.post_id ?? (p.subject_kind === "post" ? p.subject_id : null) }));
  const evals = await tx.query(`SELECT DISTINCT ON (predictor) predictor, n, lo::float8, hi::float8, value::float8 FROM public.lab_evals WHERE scope = 'live' ORDER BY predictor, computed_at DESC`);
  w.evals = evals.rows.map((e) => ({ predictor: e.predictor, n: e.n, lo: e.lo, hi: e.hi, value: e.value }));
  const tests = await tx.query(`SELECT * FROM public.lab_tests ORDER BY created_at DESC`);
  w.tests = tests.rows.map((t) => ({ id: t.id, hypothesis: t.hypothesis, arms: t.arms_json, state: t.state, verdict: t.verdict }));
  const fc = await tx.query(`SELECT * FROM public.lab_forecasts ORDER BY frozen_at DESC LIMIT 20`);
  w.forecasts = fc.rows.map((f) => ({ id: f.id, kind: f.kind, label: f.subject ?? f.kind, said: num(f.said?.usd), actual: num(f.said?.actual_usd) }));
  const brief = await tx.query(`SELECT day::text, body_json FROM public.lab_brief ORDER BY day DESC LIMIT 1`);
  w.brief = brief.rows[0] ? { day: brief.rows[0].day, lines: brief.rows[0].body_json?.lines ?? [] } : null;
  const synced = await tx.query(`SELECT max(finished_at) AS at FROM public.lab_runs WHERE state = 'done'`);
  w.syncedAt = synced.rows[0]?.at ? new Date(synced.rows[0].at).toISOString() : null;
  w.checklist.firstRunConfirmed = w.syncedAt !== null;
  const active = await tx.query(`SELECT id, state FROM public.lab_runs WHERE state IN ('queued', 'running') ORDER BY created_at DESC LIMIT 1`);
  w.activeRun = active.rows[0] ? { id: active.rows[0].id, state: active.rows[0].state } : null;
  const tp = await tx.query(`SELECT to_char(date_trunc('week', p.posted_at), 'YYYY-MM-DD') AS week, t.topic, count(*)::int AS n
      FROM public.posts p JOIN public.content_analysis a ON a.post_id = p.id, LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(a.topics) = 'array' THEN a.topics ELSE '[]'::jsonb END) AS t(topic)
     WHERE p.posted_at > $1::timestamptz - interval '12 weeks' GROUP BY 1, 2`, [asOf]);
  w.topics = tp.rows.map((t) => ({ week: t.week, topic: t.topic, count: t.n }));
  return w;
}
