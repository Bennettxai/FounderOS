/**
 * Global constants for queue names, cron schedules, and shared config.
 * Import these instead of hardcoding strings throughout the codebase.
 */

// ── Queue names ───────────────────────────────────────────────────────────────

// W1 (M03 §6.3): one QUEUE_NAMES. CINTEL had AI_ANALYZE = "ai-analyze" while
// the worker listened on "analysis", and insights / daily-report were string
// literals; every worker and producer now imports these constants, and
// scripts/queue-graph.ts checks each queue has a producer and a consumer.
export const QUEUE_NAMES = {
  SCRAPE: "scrape",
  ENRICHMENT: "enrichment",
  TRANSCRIPT: "transcript",
  ANALYSIS: "analysis",
  INSIGHTS: "insights",
  DAILY_REPORT: "daily-report",
  RSS_FETCH: "rss-fetch",
  SCORING: "scoring",
  EXPORT: "export",
  LAB_MEASURE: "lab-measure",
  LAB_STT: "lab-stt",
  LAB_RADAR: "lab-radar",
  LAB_RADAR_DAILY: "lab-radar-daily",
  LAB_LEDGER: "lab-ledger",
  LAB_PLAYBOOK: "lab-playbook",
  LAB_HOUSEKEEP: "lab-housekeep",
  LAB_ANALYSIS_SWEEP: "lab-analysis-sweep",
  LAB_RUN: "lab-run",
} as const;

/**
 * Queues that spend money. With FOS_MODE=1 the fork never schedules them:
 * Go's fos-lab-scheduler starts them after a spend reservation (W4, §6.5).
 */
export const MONEY_QUEUES: readonly string[] = [QUEUE_NAMES.SCRAPE, QUEUE_NAMES.LAB_STT, QUEUE_NAMES.LAB_RUN];

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

// ── Cron schedules (cron syntax) ──────────────────────────────────────────────

export const CRON_SCHEDULES = {
  /** Scrape all active signals — every 6 hours */
  SCRAPE_SIGNALS: "0 */6 * * *",
  /** Fetch RSS feeds — every hour */
  RSS_FETCH: "0 * * * *",
  /** Daily report generation — 6 AM UTC */
  DAILY_REPORT: "0 6 * * *",
  /** Enrichment queue drain — every 15 minutes */
  ENRICHMENT_DRAIN: "*/15 * * * *",
  /** Score recalculation — every 30 minutes */
  SCORE_RECALC: "*/30 * * * *",
  /** Feed coordinator — every 15 minutes */
  FEED_COORDINATOR: "*/15 * * * *",
  /** Transcript drain — every 5 minutes */
  TRANSCRIPT_DRAIN: "*/5 * * * *",
  /** Feed poll — every hour */
  FEED_POLL: "0 * * * *",
  /** Lab measures recompute — every 30 minutes (and after every run) */
  LAB_MEASURE: "*/30 * * * *",
  /** Analysis straggler sweep — every 15 minutes (inside reserved runs only) */
  LAB_ANALYSIS_SWEEP: "*/15 * * * *",
  /** Radar free sources (HN, Hugging Face, GitHub, vendor feeds) — hourly */
  LAB_RADAR: "5 * * * *",
  /** Radar attention (Wikipedia pageviews, the class rule) — 07:00 in LAB_TZ, before the brief */
  LAB_RADAR_DAILY: "0 7 * * *",
  /** Ledger grade and backtest — 03:30 in LAB_TZ */
  LAB_LEDGER: "30 3 * * *",
  /** Housekeeping (acked outbox rows older than 30 days) — daily */
  LAB_HOUSEKEEP: "15 4 * * *",
} as const;

// ── pg-boss job options ───────────────────────────────────────────────────────

export const JOB_OPTIONS = {
  /** Retain completed jobs for 24 hours */
  RETAIN_HOURS: 24,
  /** Default retry count */
  RETRY_LIMIT: 3,
  /** Backoff factor in seconds */
  RETRY_BACKOFF: true,
  /** Default job TTL: 10 minutes */
  EXPIRE_IN_SECONDS: 600,
} as const;

// ── Plan limits ───────────────────────────────────────────────────────────────

export const POSTS_PER_SCRAPE: Record<string, number> = {
  free: 15,
  starter: 30,
  operator: 30,
  pro: 50,
  business: 100,
  analyst: 100,
  enterprise: 500,
};

// ── Provider tokens ───────────────────────────────────────────────────────────

export const PG_BOSS_TOKEN = "PG_BOSS";
