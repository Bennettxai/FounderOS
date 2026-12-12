/**
 * The Radar pipeline for one workspace, inside its RLS transaction (M03 §6.4
 * M5; GladOS 05 §4 `radar.events`): store items, score and qualify them,
 * attach or create events, the X crowd rule, confirm (t0), expire, coverage,
 * windows, and the per-source status. Network calls never happen in here.
 */
import type { Tx } from "../../internal/workspace-tx";
import * as store from "../store/lab.store";
import { angleByRule } from "./angles";
import type { RawItem } from "./fetch";
import { canonicalKey, canonicalUrl, familyVersionNear, hfFamily, matchEvent, mentions, nameFromTitle, type EventKeys } from "./names";
import { CANDIDATE_TTL_H, classify, confirmation, CREATES, FAMILY_OF, newWave, qualifies, robustZ, velocity, type AttentionDay, type RadarFamily, type RadarSourceId } from "./rules";
import type { SourceStatus } from "./sources";
import { noveltyByRule, windowFor, type EventClass } from "./windows";

const H = 3_600_000;
const DAY = 24 * H;
const iso = (v: unknown) => new Date(v as string).toISOString();

export type PipelineResult = { stored: number; qualified: number; attached: number; created: number; confirmed: number; expired: number; coverage: number };

/** The product name a ping carries, by source (GladOS 05 §6.1); null leaves the ping unnamed (it can still match by URL or repo). */
export function nameFor(it: RawItem): string | null {
  switch (it.source) {
    case "vendor":
    case "hn":
      return nameFromTitle(it.title);
    case "x":
      return it.isLaunch ? nameFromTitle(it.title) : null;
    case "hf_models":
    case "hf_spaces":
      return hfFamily(it.externalId);
    case "github":
      return (it.externalId.split("/")[1] ?? it.externalId).replace(/[-_]/g, " ");
    case "producthunt":
      return it.title;
    case "tiktok_cc":
      return it.title.replace(/^#/, "");
  }
}

const repoOf = (it: RawItem): string | null => (it.source === "hf_models" || it.source === "hf_spaces" ? `hf:${hfFamily(it.externalId)}` : it.source === "github" ? `gh:${it.externalId.toLowerCase()}` : null);

type Stored = { id: number; source: RadarSourceId; family: RadarFamily; key: string | null; name: string | null; url: string | null; repo: string | null; qualifies: boolean; isLaunch: boolean; sourceTime: string; eventId: string | null };

/** Upsert, score and qualify one batch. */
export async function storeItems(c: Tx, items: readonly RawItem[], now: Date): Promise<Stored[]> {
  const out: Stored[] = [];
  const nowIso = now.toISOString();
  for (const it of items) {
    const name = nameFor(it);
    const key = name ? canonicalKey(name) || null : null;
    const repo = repoOf(it);
    const meta = { ...it.meta, ...(repo ? { repo } : {}), ...(canonicalUrl(it.url) ? { curl: canonicalUrl(it.url) } : {}) };
    const r = await c.query(
      `INSERT INTO public.lab_radar_items (workspace_id, source, family, external_id, title, url, name, key, metric, rank, is_launch, source_time, first_seen_at, last_seen_at, meta)
       VALUES (public.fos_ws(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13)
       ON CONFLICT (workspace_id, source, external_id) DO UPDATE SET
         prev_metric = public.lab_radar_items.metric, prev_seen_at = public.lab_radar_items.last_seen_at, metric = EXCLUDED.metric, rank = EXCLUDED.rank,
         title = EXCLUDED.title, url = coalesce(EXCLUDED.url, public.lab_radar_items.url), name = coalesce(public.lab_radar_items.name, EXCLUDED.name), key = coalesce(public.lab_radar_items.key, EXCLUDED.key),
         is_launch = public.lab_radar_items.is_launch OR EXCLUDED.is_launch, last_seen_at = EXCLUDED.last_seen_at, meta = public.lab_radar_items.meta || EXCLUDED.meta
       RETURNING id, metric, prev_metric, prev_seen_at, first_seen_at, last_seen_at, source_time, event_id, key, name, is_launch, meta`,
      [it.source, FAMILY_OF[it.source], it.externalId.slice(0, 500), it.title.slice(0, 500), it.url, name, key, it.metric, it.rank, it.isLaunch, it.sourceTime ?? nowIso, nowIso, JSON.stringify(meta)],
    );
    const row = r.rows[0];
    const metric = row.metric === null ? null : Number(row.metric);
    const prev = row.prev_metric === null ? null : Number(row.prev_metric);
    const v = velocity({ source: it.source, metric, prevMetric: prev, sourceTime: iso(row.source_time), firstSeenAt: iso(row.first_seen_at), prevSeenAt: row.prev_seen_at ? iso(row.prev_seen_at) : null, lastSeenAt: iso(row.last_seen_at) });
    const base = await c.query<{ v: string }>(`SELECT velocity_per_h AS v FROM public.lab_radar_items WHERE source = $1 AND id <> $2 AND velocity_per_h IS NOT NULL AND first_seen_at > $3::timestamptz - interval '30 days'`, [it.source, row.id, nowIso]);
    const baseline = base.rows.map((b) => Number(b.v));
    const z = robustZ(v, baseline);
    const q = qualifies({ source: it.source, metric, rank: it.rank, prevMetric: prev, velocity: v, z, baselineN: baseline.length, isLaunch: row.is_launch, firstSeenAt: iso(row.first_seen_at), meta: row.meta });
    // A ping that once qualified keeps qualifying (its t0 contribution stands).
    const u = await c.query<{ qualifies: boolean }>(`UPDATE public.lab_radar_items SET velocity_per_h = $2, robust_z = $3, qualifies = qualifies OR $4, reason = coalesce($5, reason) WHERE id = $1 RETURNING qualifies`, [row.id, v, z, q.ok, q.reason]);
    out.push({ id: row.id, source: it.source, family: FAMILY_OF[it.source], key: row.key, name: row.name, url: it.url, repo, qualifies: u.rows[0].qualifies, isLaunch: row.is_launch, sourceTime: iso(row.source_time), eventId: row.event_id });
  }
  return out;
}

/** Live events as matching keys (candidate, confirmed, expired within 30 days). */
async function eventKeys(c: Tx, now: Date): Promise<(EventKeys & { status: string })[]> {
  const r = await c.query(
    `SELECT e.id, e.name, e.key, e.aliases, e.first_seen_at, e.status,
            coalesce(array_agg(DISTINCT i.meta->>'curl') FILTER (WHERE i.meta ? 'curl'), '{}') AS urls,
            coalesce(array_agg(DISTINCT i.meta->>'repo') FILTER (WHERE i.meta ? 'repo'), '{}') AS repos
       FROM public.lab_events e LEFT JOIN public.lab_radar_items i ON i.event_id = e.id
      WHERE e.merged_into IS NULL AND e.status IN ('candidate', 'confirmed', 'expired') AND e.first_seen_at > $1::timestamptz - interval '30 days'
      GROUP BY e.id`,
    [now.toISOString()],
  );
  return r.rows.map((e) => ({ id: e.id, key: e.key ?? canonicalKey(e.name), aliases: e.aliases ?? [], firstSeenAt: iso(e.first_seen_at), urls: e.urls, repos: e.repos, status: e.status }));
}

async function attachTo(c: Tx, s: Pick<Stored, "id" | "family" | "url" | "sourceTime" | "key">, eventId: string): Promise<void> {
  await c.query(`UPDATE public.lab_radar_items SET event_id = $2 WHERE id = $1`, [s.id, eventId]);
  await c.query(`INSERT INTO public.lab_event_pings (event_id, workspace_id, source, at, url, weight) VALUES ($1, public.fos_ws(), $2, $3, $4, 1)`, [eventId, s.family, s.sourceTime, s.url]);
  if (s.key) await c.query(`UPDATE public.lab_events SET aliases = array_append(aliases, $2) WHERE id = $1 AND coalesce(key, '') <> $2 AND NOT ($2 = ANY(aliases))`, [eventId, s.key]);
}

/** Attach every unattached ping that matches an event; a qualifying unmatched ping from a creating source starts a candidate. */
export async function attachOrCreate(c: Tx, rows: readonly Stored[], now: Date): Promise<{ attached: number; created: number }> {
  let attached = 0;
  let created = 0;
  const events = await eventKeys(c, now);
  for (const s of rows) {
    if (s.eventId) continue;
    const hit = matchEvent({ key: s.key, url: s.url, repo: s.repo, at: s.sourceTime }, events);
    if (hit) {
      const e = events.find((x) => x.id === hit.id)!;
      if (e.status === "expired") {
        if (!s.qualifies || Date.parse(s.sourceTime) - Date.parse(e.firstSeenAt) > 14 * DAY) continue;
        await c.query(`UPDATE public.lab_events SET status = 'candidate' WHERE id = $1`, [e.id]);
        e.status = "candidate";
      }
      await attachTo(c, s, hit.id);
      if (s.key && s.key !== e.key && !e.aliases.includes(s.key)) e.aliases.push(s.key);
      const cu = canonicalUrl(s.url);
      if (cu) e.urls.push(cu);
      if (s.repo) e.repos.push(s.repo);
      attached++;
      continue;
    }
    if (!s.qualifies || !s.key || !s.name || !CREATES.has(s.source) || (s.source === "x" && !s.isLaunch)) continue;
    const novelty = noveltyByRule(s.name, { vendor: s.family === "vendor" || s.isLaunch, github: s.family === "github", hf: s.family === "hf" });
    const ins = await c.query<{ id: string }>(`INSERT INTO public.lab_events (workspace_id, name, key, status, novelty, class, first_seen_at) VALUES (public.fos_ws(), $1, $2, 'candidate', $3, 'unknown', $4) RETURNING id`, [s.name.slice(0, 120), s.key, novelty, now.toISOString()]);
    const id = ins.rows[0].id;
    await attachTo(c, s, id);
    events.push({ id, key: s.key, aliases: [], firstSeenAt: now.toISOString(), urls: canonicalUrl(s.url) ? [canonicalUrl(s.url)!] : [], repos: s.repo ? [s.repo] : [], status: "candidate" });
    created++;
    attached++;
  }
  return { attached, created };
}

/** The X crowd rule (GladOS 05 §6.4): 3 or more watched authors naming one event within 6 h make one qualifying X ping. */
export async function xCrowd(c: Tx, now: Date): Promise<number> {
  const tweets = await c.query(`SELECT id, title, meta->>'author' AS author, source_time FROM public.lab_radar_items WHERE source = 'x' AND NOT is_launch AND event_id IS NULL AND source_time > $1::timestamptz - interval '6 hours'`, [now.toISOString()]);
  if (tweets.rowCount === 0) return 0;
  let written = 0;
  for (const e of await eventKeys(c, now)) {
    if (e.status === "expired") continue;
    const keys = [e.key, ...e.aliases].filter(Boolean);
    const hits = tweets.rows.filter((t) => keys.some((k) => mentions(t.title, k)));
    const authors = new Set(hits.map((t) => t.author).filter(Boolean));
    if (authors.size < 3) continue;
    const at = new Date(Math.min(...hits.map((t) => Date.parse(t.source_time)))).toISOString();
    const ext = `x:${e.id}:${at.slice(0, 13)}`;
    const ins = await c.query<{ id: number }>(
      `INSERT INTO public.lab_radar_items (workspace_id, source, family, external_id, title, metric, is_launch, qualifies, reason, source_time, first_seen_at, last_seen_at, meta)
       VALUES (public.fos_ws(), 'x', 'x', $1, $2, $3, false, true, $4, $5, $6, $6, '{"synthetic": true}') ON CONFLICT (workspace_id, source, external_id) DO NOTHING RETURNING id`,
      [ext, `${authors.size} watched accounts on ${e.key}`, authors.size, `X: ${authors.size} watched accounts within 6 hours`, at, now.toISOString()],
    );
    if (ins.rows[0]) {
      await attachTo(c, { id: ins.rows[0].id, family: "x", url: null, sourceTime: at, key: null }, e.id);
      written++;
    }
  }
  return written;
}

/** Candidates confirm by T1 (a vendor launch) or T2 (two families within 72 h); t0 only ever moves earlier; 72 h unconfirmed expires. */
export async function confirmEvents(c: Tx, now: Date): Promise<{ confirmed: number; expired: number }> {
  const r = await c.query(
    `SELECT e.id, e.status, e.t0, e.name, e.novelty, i.family, bool_or(i.is_launch) AS launch, min(i.source_time) AS at
       FROM public.lab_events e JOIN public.lab_radar_items i ON i.event_id = e.id AND i.qualifies
      WHERE e.merged_into IS NULL AND e.status IN ('candidate', 'confirmed')
      GROUP BY e.id, i.family`,
  );
  type Pending = { status: string; t0: string | null; name: string; novelty: string | null; firsts: { family: RadarFamily; at: string; vendorLaunch: boolean }[] };
  const byEvent = new Map<string, Pending>();
  for (const x of r.rows) {
    const e: Pending = byEvent.get(x.id) ?? { status: x.status, t0: x.t0 ? iso(x.t0) : null, name: x.name, novelty: x.novelty, firsts: [] };
    e.firsts.push({ family: x.family, at: iso(x.at), vendorLaunch: x.family === "x" && x.launch });
    byEvent.set(x.id, e);
  }
  let confirmed = 0;
  for (const [id, e] of byEvent) {
    const got = confirmation(e.firsts);
    if (!got) continue;
    if (e.status === "candidate") {
      const fam = new Set(e.firsts.map((f) => f.family));
      const novelty = e.novelty ?? noveltyByRule(e.name, { vendor: fam.has("vendor"), github: fam.has("github"), hf: fam.has("hf") });
      await c.query(`UPDATE public.lab_events SET status = 'confirmed', t0 = $2, t0_rule = $3, window_opens_at = $2, confirmed_at = $4, novelty = $5 WHERE id = $1`, [id, got.t0, got.rule, now.toISOString(), novelty]);
      confirmed++;
    } else if (e.t0 && Date.parse(got.t0) < Date.parse(e.t0)) {
      await c.query(`UPDATE public.lab_events SET t0 = $2, window_opens_at = CASE WHEN wave_started_at IS NULL THEN $2 ELSE window_opens_at END, t0_revised_at = $3 WHERE id = $1`, [id, got.t0, now.toISOString()]);
    }
  }
  const ex = await c.query(`UPDATE public.lab_events SET status = 'expired' WHERE status = 'candidate' AND first_seen_at < $1::timestamptz - make_interval(hours => $2) RETURNING id`, [now.toISOString(), CANDIDATE_TTL_H]);
  return { confirmed, expired: ex.rowCount ?? 0 };
}

/** Coverage (GladOS 05 §11.1, rules C1 and C2): tracked and owned posts from t0 - 24 h to t0 + 30 d that name the event. */
export async function matchCoverage(c: Tx, now: Date): Promise<number> {
  const ev = await c.query(`SELECT id, name, key, aliases, t0 FROM public.lab_events WHERE status = 'confirmed' AND merged_into IS NULL AND NOT dismissed AND t0 IS NOT NULL AND t0 > $1::timestamptz - interval '37 days'`, [now.toISOString()]);
  if (ev.rowCount === 0) return 0;
  const from = Math.min(...ev.rows.map((e) => Date.parse(e.t0))) - DAY;
  const posts = await c.query(
    `SELECT p.id, coalesce(p.caption, '') AS caption, left(coalesce(p.transcript, ''), 600) AS transcript, p.posted_at, c.lab_kind, coalesce(m.is_breakout, false) AS is_breakout
       FROM public.posts p JOIN public.creators c ON c.id = p.creator_id LEFT JOIN public.lab_measures m ON m.post_id = p.id
      WHERE c.lab_kind IN ('tracked', 'owned') AND p.posted_at >= $1::timestamptz`,
    [new Date(from).toISOString()],
  );
  let n = 0;
  for (const e of ev.rows) {
    const t0 = Date.parse(e.t0);
    const keys = [e.key ?? canonicalKey(e.name), ...(e.aliases ?? [])].filter(Boolean) as string[];
    for (const p of posts.rows) {
      const at = Date.parse(p.posted_at);
      if (at < t0 - DAY || at > t0 + 30 * DAY) continue;
      const text = `${p.caption} ${p.transcript}`;
      const rule = keys.some((k) => mentions(text, k)) ? "name" : keys.some((k) => familyVersionNear(text, k)) ? "family_version" : null;
      if (!rule) continue;
      await c.query(
        `INSERT INTO public.lab_event_coverage (event_id, workspace_id, post_id, angle, is_breakout, is_owned, confidence, confirmed, match_rule)
         VALUES ($1, public.fos_ws(), $2, $3, $4, $5, 'high', true, $6)
         ON CONFLICT (event_id, post_id) DO UPDATE SET is_breakout = EXCLUDED.is_breakout`,
        [e.id, p.id, angleByRule(`${p.caption.slice(0, 200)} ${p.transcript}`), p.is_breakout, p.lab_kind === "owned", rule],
      );
      n++;
    }
  }
  return n;
}

/** Writes each confirmed event's window (state and close) from its class, its t0 or wave start, and coverage (§10). */
export async function persistWindows(c: Tx, now: Date): Promise<void> {
  const active = await c.query<{ n: number }>(`SELECT count(DISTINCT c.id)::int AS n FROM public.creators c JOIN public.posts p ON p.creator_id = c.id WHERE c.lab_kind = 'tracked' AND NOT c.lab_paused AND p.posted_at > $1::timestamptz - interval '30 days'`, [now.toISOString()]);
  const ev = await c.query(`SELECT id, class, coalesce(wave_started_at, t0, window_opens_at, first_seen_at) AS opens FROM public.lab_events WHERE status = 'confirmed' AND merged_into IS NULL`);
  for (const e of ev.rows) {
    const cov = await c.query(
      `SELECT count(DISTINCT p.creator_id) FILTER (WHERE NOT v.is_owned AND v.confidence = 'high')::int AS covered,
              coalesce(array_agg(m.ratio ORDER BY p.posted_at DESC) FILTER (WHERE m.ratio IS NOT NULL), '{}') AS ratios
         FROM public.lab_event_coverage v JOIN public.posts p ON p.id = v.post_id LEFT JOIN public.lab_measures m ON m.post_id = p.id WHERE v.event_id = $1`,
      [e.id],
    );
    const w = windowFor({ klass: e.class as EventClass, opensAt: iso(e.opens), coveredCreators: cov.rows[0].covered, activeTrackedCreators: active.rows[0].n, latestCoverRatios: (cov.rows[0].ratios as string[]).map(Number) }, now.toISOString());
    await c.query(`UPDATE public.lab_events SET window_state = $2, window_closes_at = $3 WHERE id = $1`, [e.id, w.state, w.closesAt]);
  }
}

/** Merges this run's per-source results into the workspace's `radar:status` prior. */
export async function writeStatus(c: Tx, status: Record<string, SourceStatus>): Promise<void> {
  if (Object.keys(status).length === 0) return;
  const cur = await c.query<{ value: Record<string, SourceStatus> }>(`SELECT value FROM public.lab_priors WHERE key = 'radar:status'`);
  const prev = cur.rows[0]?.value ?? {};
  const next: Record<string, SourceStatus> = { ...prev };
  for (const [k, s] of Object.entries(status)) next[k] = { okAt: s.okAt ?? prev[k]?.okAt ?? null, error: s.error, items: s.items };
  await store.upsertPrior(c, "radar:status", next);
}

/** One batch through the whole pipeline. */
export async function runPipeline(c: Tx, items: readonly RawItem[], now: Date, status: Record<string, SourceStatus> = {}): Promise<PipelineResult> {
  const rows = await storeItems(c, items, now);
  const a = await attachOrCreate(c, rows, now);
  await xCrowd(c, now);
  const cf = await confirmEvents(c, now);
  const cov = await matchCoverage(c, now);
  await persistWindows(c, now);
  await writeStatus(c, status);
  return { stored: rows.length, qualified: rows.filter((r) => r.qualifies).length, attached: a.attached, created: a.created, confirmed: cf.confirmed, expired: cf.expired, coverage: cov };
}

/** The confirmed events the daily attention pass reads (t0 in the last 60 days). */
export async function attentionTargets(c: Tx, now: Date): Promise<{ id: string; name: string; key: string; t0: string; klass: EventClass; wikiArticle: string | null; waveStartedAt: string | null }[]> {
  const r = await c.query(`SELECT id, name, key, t0, class, wiki_article, wave_started_at FROM public.lab_events WHERE status = 'confirmed' AND merged_into IS NULL AND t0 > $1::timestamptz - interval '60 days'`, [now.toISOString()]);
  return r.rows.map((e) => ({ id: e.id, name: e.name, key: e.key ?? canonicalKey(e.name), t0: iso(e.t0), klass: e.class, wikiArticle: e.wiki_article, waveStartedAt: e.wave_started_at ? iso(e.wave_started_at) : null }));
}

/** Stores an event's attention series and applies the class rule and the new-wave rule (§9). */
export async function applyAttention(c: Tx, e: { id: string; t0: string; klass: EventClass; waveStartedAt: string | null }, a: { series: AttentionDay[]; basis: "wikipedia" | "hn"; article: string | null }, now: Date): Promise<EventClass> {
  let klass = classify(a.series, e.t0, now.toISOString(), e.klass) ?? e.klass;
  const wave = klass !== "unknown" ? newWave(a.series, e.waveStartedAt ?? e.t0) : null;
  if (wave) klass = "adopted";
  await c.query(
    `UPDATE public.lab_events SET attention_json = $2, class_basis = $3, wiki_article = coalesce($4, wiki_article), class = $5,
            wave_started_at = coalesce($6, wave_started_at), window_opens_at = coalesce($6, window_opens_at) WHERE id = $1`,
    [e.id, JSON.stringify(a.series), a.basis, a.article, klass, wave],
  );
  return klass;
}

/** Unattached items only feed the 30-day baseline (GladOS 05 §5.6). */
export async function pruneItems(c: Tx, now: Date): Promise<number> {
  const r = await c.query(`DELETE FROM public.lab_radar_items WHERE event_id IS NULL AND first_seen_at < $1::timestamptz - interval '30 days'`, [now.toISOString()]);
  return r.rowCount ?? 0;
}
