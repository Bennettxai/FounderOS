import { z } from "zod";

/**
 * View models (M03 §3, GladOS D13): every page and sheet arrives as one of
 * these, built in the fork. The web renders `text` and never formats a
 * `Num.value`. These zod schemas are the source of openapi.internal.yaml's
 * components (scripts/gen-contract.ts), Go's contentlab.yaml copies, and the
 * web's generated types.
 */

export const NumSchema = z.object({
  value: z.number().nullable(),
  n: z.number().int().nullable(),
  text: z.string(),
  lo: z.number().nullable().optional(),
  hi: z.number().nullable().optional(),
});

export const ModeStateSchema = z.enum(["not_configured", "empty", "thin", "ready", "running", "degraded"]);
export const ModeSchema = z.object({
  state: ModeStateSchema,
  banner: z.string().nullable(),
  body: z.string().nullable(),
  provider: z.string().nullable(),
  setup: z.string().nullable(),
});

export const ContextSchema = z.object({ route: z.string(), ids: z.array(z.string()), summary: z.string().max(4000) });

/** A region's own state (W10 §7): ready, empty, not_configured or thin. */
export const SectionStateSchema = z.enum(["ready", "empty", "not_configured", "thin"]);
/**
 * Go's not-configured page shell (W10-21) names every region with its state
 * and Set up href; the fork's own views leave it out.
 */
export const SectionsSchema = z.record(z.string(), z.object({ state: SectionStateSchema, setup: z.string().nullable() }));

export const FrameSchema = z.object({
  synced_at: z.string().nullable(),
  synced_text: z.string(),
  mode: ModeSchema,
  open_windows: z.number().int(),
  /** The Ideas and Ledger tab counts (W10-01): open ideas, predictions graded in the last 30 days; null when no source gives them. */
  open_ideas: z.number().int().nullable(),
  graded_month: z.number().int().nullable(),
  checklist_done: z.boolean(),
  dry: z.boolean(),
  active_run: z.object({ run_id: z.string(), state: z.string() }).nullable(),
});

const base = {
  frame: FrameSchema,
  context: ContextSchema,
  sample: z.boolean(),
  as_of: z.string(),
  sections: SectionsSchema.optional(),
};

export const ChecklistItemSchema = z.object({ id: z.string(), label: z.string(), done: z.boolean(), href: z.string().nullable() });
export const DotSchema = z.object({ day: z.string(), value: z.number().nullable(), lit: z.boolean() });
export const ToneSchema = z.enum(["up", "down", "flat"]);

export const PostCardSchema = z.object({
  id: z.string(),
  platform: z.string(),
  creator: z.string(),
  caption: z.string(),
  thumb_url: z.string().nullable(),
  post_url: z.string().nullable(),
  owned: z.boolean(),
  ratio: NumSchema,
  interval_text: z.string().nullable(),
  read_state: z.string(),
  dual_high: z.boolean(),
  is_breakout: z.boolean(),
  volatility_class: z.string().nullable(),
  quadrant: z.string().nullable(),
  spark: z.array(z.number()),
  posted_at: z.string(),
});

const ActionSchema = z.object({ label: z.string(), href: z.string() });
const LinkSchema = z.object({ text: z.string(), href: z.string() });

/**
 * The creator network on Today (W10-04, W10-05; GladOS hero-graphs.ts). Nodes
 * come sorted by breakouts (most first), which is the arrow-key order; edges
 * index into that list. Positions sit on the unit sphere; `size` is the node's
 * share of the largest breakout count; `labelled` marks the top 3.
 */
export const CreatorNetworkViewSchema = z.object({
  state: SectionStateSchema,
  label: z.string(),
  nodes: z.array(
    z.object({
      id: z.string(),
      handle: z.string(),
      name: z.string(),
      platform: z.string(),
      breakouts: z.number().int(),
      hot: z.boolean(),
      topic: z.string().nullable(),
      href: z.string(),
      title: z.string(),
      size: z.number(),
      labelled: z.boolean(),
      x: z.number(),
      y: z.number(),
      z: z.number(),
    }),
  ),
  edges: z.array(z.object({ a: z.number().int(), b: z.number().int(), kind: z.enum(["event", "topic"]), w: z.number() })),
  max_breakouts: z.number().int(),
  drawn: z.number().int(),
  total: z.number().int(),
  summary: z.string(),
  brief_finding: LinkSchema.nullable(),
  action: ActionSchema.nullable(),
});

/**
 * The breakouts chart on Today (W10-06, W10-07). Points come in draw order:
 * the field, then breakouts, then this week's (`level`), each oldest first.
 * `y` is the ratio held inside `y_domain` for drawing; `ratio` is the real one.
 * Guides, ticks and the shaded band are the view's, so the card computes nothing.
 */
export const BreakoutChartViewSchema = z.object({
  state: SectionStateSchema,
  label: z.string(),
  window_days: z.literal(14),
  points: z.array(
    z.object({
      post_id: z.string(),
      href: z.string(),
      handle: z.string(),
      age_d: z.number(),
      ratio: z.number(),
      y: z.number(),
      breakout: z.boolean(),
      this_week: z.boolean(),
      level: z.enum(["field", "breakout", "glow"]),
      title: z.string(),
    }),
  ),
  x_domain: z.array(z.number()).length(2),
  x_ticks: z.array(z.object({ value: z.number(), label: z.string() })),
  y_domain: z.array(z.number()).length(2),
  guides: z.array(z.object({ value: z.number(), label: z.string(), emphasis: z.boolean(), dashed: z.boolean() })),
  band: z.object({ from: z.number(), to: z.number(), label: z.string() }),
  threshold: z.literal(3),
  this_week: z.number().int(),
  last_week: z.number().int(),
  not_drawn: z.number().int(),
  not_drawn_text: z.string().nullable(),
  summary: z.string(),
  window: z.object({ event_id: z.string(), name: z.string(), closes_in: z.string(), angle_copy: z.string(), href: z.string() }).nullable(),
  action: ActionSchema.nullable(),
});

export const HeroGraphsSchema = z.object({ network: CreatorNetworkViewSchema, chart: BreakoutChartViewSchema });

/** One of the hero pair's two clouds (last period, this period), with its n. */
const CloudSchema = z.object({ id: z.enum(["prev", "cur"]), label: z.string(), total: z.number().int(), lit: z.number().int() });
const StudioStateSchema = z.object({ state: z.enum(["not_sent", "sent", "studio_off"]), studio_idea_id: z.string().nullable(), text: z.string() });

export const TodayPageViewSchema = z.object({
  page: z.literal("today"),
  ...base,
  period: z.number().int(),
  platform: z.string().nullable(),
  platforms: z.array(z.string()),
  platform_label: z.string(),
  hero_a: z.object({ label: z.string(), value: NumSchema, delta: NumSchema.nullable(), tone: ToneSchema.nullable(), age_matched: z.boolean(), dots: z.array(DotSchema), dots_prev: z.array(DotSchema), clouds: z.array(CloudSchema) }),
  hero_b: z.object({ label: z.string(), value: NumSchema, delta: NumSchema.nullable(), tone: ToneSchema.nullable(), sub: z.string(), dots: z.array(DotSchema), dots_prev: z.array(DotSchema), clouds: z.array(CloudSchema) }),
  hero_graphs: HeroGraphsSchema,
  brief: z.object({ day: z.string(), lines: z.array(z.string()), cited: z.array(z.object({ post_id: z.string(), caption: z.string(), ratio_text: z.string(), creator: z.string() })) }).nullable(),
  window: z.object({ event_id: z.string(), name: z.string(), state: z.string(), closes_in: z.string(), progress: z.number(), angle: z.string(), angle_label: z.string(), angle_copy: z.string() }).nullable(),
  your_posts: z.array(PostCardSchema),
  your_posts_total: z.number().int(),
  launches: z.array(z.object({ event_id: z.string(), name: z.string(), class: z.string(), class_label: z.string(), state: z.string(), closes_in: z.string(), progress: z.number(), opens_at: z.string(), closes_at: z.string() })),
  next_to_make: z.array(z.object({ idea_id: z.string(), title: z.string(), window_text: z.string().nullable(), grounded: z.string(), script_id: z.string().nullable(), studio: StudioStateSchema })),
  pipeline: z.array(z.object({ key: z.string(), label: z.string(), count: NumSchema, conversion: z.string().nullable() })),
  ledger_line: z.string(),
  ledger: z.object({ predictions: NumSchema, pairwise: NumSchema, note: z.string().nullable() }),
  checklist: z.array(ChecklistItemSchema).nullable(),
  setup_bar: z.object({ done: z.number().int(), total: z.number().int(), text: z.string() }).nullable(),
});

export const EventLaneSchema = z.object({
  event_id: z.string(),
  name: z.string(),
  class: z.string(),
  novelty: z.string().nullable(),
  state: z.string(),
  progress: z.number(),
  opens_at: z.string(),
  closing_at: z.string(),
  closes_at: z.string(),
  reason: z.string().nullable(),
  sources: z.number().int(),
  closes_in: z.string(),
});

export const RadarPageViewSchema = z.object({
  page: z.literal("radar"),
  ...base,
  filters: z.object({ class: z.array(z.string()), state: z.array(z.string()) }),
  /** Open windows (W10-15): the count and up to 3 closing soonest. */
  open: z.object({ count: NumSchema, soonest: z.array(z.object({ event_id: z.string(), name: z.string(), state: z.string(), closes_in: z.string() })) }),
  lanes: z.array(EventLaneSchema),
  selected_event: z.string().nullable(),
  pings: z.object({ sources: z.array(z.string()), days: z.array(z.string()), cells: z.array(z.array(z.number().int())) }).nullable(),
  watching: z.array(z.object({ event_id: z.string(), name: z.string(), source: z.string() })),
  watching_count: NumSchema,
  tide: z.object({ weeks: z.array(z.string()), series: z.array(z.object({ topic: z.string(), values: z.array(z.number()) })) }),
  rising: z.array(z.object({ topic: z.string(), trend: z.enum(["rising", "peaking", "declining"]), velocity: NumSchema, delta: NumSchema, spark: z.array(z.number()) })),
  lead_time: z.array(z.object({ class: z.string(), source: z.string(), median_lead: z.string(), n: z.number().int(), share_leading: z.string() })),
  sources: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      family: z.string().nullable(),
      cadence: z.string(),
      cost: z.enum(["free", "priced"]),
      line: z.string().nullable(),
      state: z.enum(["live", "not_set_up", "error"]),
      detail: z.string().nullable(),
      setup: z.string().nullable(),
      last_ok: z.string().nullable(),
    }),
  ),
});

export const BreakoutsPageViewSchema = z.object({
  page: z.literal("breakouts"),
  ...base,
  filters: z.object({ platform: z.string().nullable(), format: z.string().nullable(), quadrant: z.string().nullable(), days: z.number().int(), dual_high: z.boolean(), mine: z.boolean(), creator: z.string().nullable() }),
  creator: z.object({ id: z.string(), handle: z.string() }).nullable(),
  platforms: z.array(z.string()),
  formats: z.array(z.string()),
  dual_high_gate: z.string().nullable(),
  field: z.object({
    points: z.array(z.object({ post_id: z.string(), x: z.number(), y: z.number(), owned: z.boolean(), dual_high: z.boolean(), quadrant: z.string().nullable(), label: z.string() })),
    x_label: z.string(),
    y_label: z.string(),
    x_split: z.number().nullable(),
    y_split: z.number().nullable(),
    bins: z.object({ x_edges: z.array(z.number()), y_edges: z.array(z.number()), counts: z.array(z.array(z.number().int())) }),
    n: z.number().int(),
    /** Posts in the filter that the field can't place (no ratio, no depth, or under 5 baseline posts). */
    not_drawn_text: z.string().nullable(),
  }),
  cards: z.array(PostCardSchema),
  next_cursor: z.string().nullable(),
});

export const PlaybookPageViewSchema = z.object({
  page: z.literal("playbook"),
  ...base,
  families: z.array(z.object({ id: z.string(), label: z.string(), breakouts: z.number().int() })),
  family: z.string().nullable(),
  gate: z.object({ text: z.string(), cases: z.number().int(), controls: z.number().int(), eta: z.string().nullable() }).nullable(),
  beats: z.object({ labels: z.array(z.string()), breakouts: z.array(z.number()), yours: z.array(z.number()), wpm: z.object({ breakouts: NumSchema, yours: NumSchema }), duration: z.object({ breakouts: NumSchema, yours: NumSchema }) }).nullable(),
  lifts: z.array(z.object({ feature: z.string(), value: z.string(), lift: NumSchema, log_lift: z.number(), log_lo: z.number(), log_hi: z.number(), cases: z.number().int(), controls: z.number().int(), confirmed: z.boolean() })),
  hidden_line: z.string().nullable(),
  dna: z.object({ axes: z.array(z.string()), yours: z.array(z.number()), breakouts: z.array(z.number()), gaps: z.array(z.string()) }).nullable(),
  rules: z.array(z.object({ rule: z.string(), source: z.string(), agrees: z.string(), n: z.number().int() })),
});

export const IdeaRowSchema = z.object({
  idea_id: z.string(),
  title: z.string(),
  angle: z.string(),
  group: z.enum(["window_open", "early", "no_window", "scripts", "used", "dismissed"]),
  window_text: z.string().nullable(),
  grounded: z.string(),
  state: z.string(),
  sent_to_studio: z.boolean(),
});

export const IdeaDetailSchema = z.object({
  idea_id: z.string(),
  title: z.string(),
  angle: z.string(),
  state: z.string(),
  tension: z.object({ belief: z.string(), reframe: z.string() }).nullable(),
  target_shape: z.string().nullable(),
  prediction: z.object({ shown: z.boolean(), text: z.string() }),
  hook_recs: z.array(z.string()),
  variants: z.array(z.string()),
  grounding: z.array(z.object({ post_id: z.string(), creator: z.string(), caption: z.string(), ratio_text: z.string(), post_url: z.string().nullable(), thumb_url: z.string().nullable() })),
  script_id: z.string().nullable(),
  event_id: z.string().nullable(),
  studio: StudioStateSchema,
});

export const IdeasPageViewSchema = z.object({
  page: z.literal("ideas"),
  ...base,
  spread: z.object({ text: z.string(), pct: NumSchema }),
  groups: z.array(z.object({ id: z.string(), label: z.string(), items: z.array(IdeaRowSchema) })),
  selected: IdeaDetailSchema.nullable(),
  generate: z.object({ enabled: z.boolean(), text: z.string() }),
});

export const LedgerPageViewSchema = z.object({
  page: z.literal("ledger"),
  ...base,
  calibration: z.string(),
  /** The calibration as a figure ("6 of 9") and its note ("at chance until n 20"), W10-19. */
  calibration_figure: z.string().nullable(),
  calibration_note: z.string().nullable(),
  reliability: z.array(z.object({ band: z.string(), predicted: NumSchema, landed: NumSchema, n: z.number().int() })),
  predictors: z.array(z.object({ id: z.string(), label: z.string(), verdict: z.string(), text: z.string(), n: z.number().int(), hidden: z.boolean(), reason: z.string().nullable(), never_hidden: z.boolean() })),
  predictions: z.array(z.object({ id: z.string(), post: z.string(), predictor: z.string(), said: z.string(), happened: z.string(), result: z.string(), frozen_at: z.string() })),
  tests: z.array(z.object({ id: z.string(), hypothesis: z.string(), arms: z.string(), state: z.string(), verdict: z.string() })),
  forecasts: z.array(z.object({ kind: z.string(), label: z.string(), said: NumSchema, actual: NumSchema })),
});

export const PostSheetViewSchema = z.object({
  kind: z.literal("post"),
  ...base,
  post: PostCardSchema,
  z_text: z.string(),
  confidence: z.string(),
  checkpoints: z.array(z.object({ age_h: z.number(), age_text: z.string(), views: z.number().nullable(), base_lo: z.number().nullable(), base_hi: z.number().nullable() })),
  platform_note: z.string().nullable(),
  outside_push: z.object({ allowed: z.boolean(), reason: z.string().nullable(), note: z.string().nullable(), auto: z.boolean(), auto_text: z.string().nullable() }),
});

export const EventSheetViewSchema = z.object({
  kind: z.literal("event"),
  ...base,
  event: EventLaneSchema,
  pings: z.array(z.object({ source: z.string(), count: z.number().int() })),
  angles: z.array(z.object({ angle: z.string(), label: z.string(), taken: z.boolean(), breakouts: z.number().int(), median_ratio: NumSchema, recommended: z.boolean() })),
  recommended: z.object({ angle: z.string(), copy: z.string() }),
  can_make: z.boolean(),
});

export const IdeaSheetViewSchema = z.object({ kind: z.literal("idea"), ...base, idea: IdeaDetailSchema });

export const ScriptSheetViewSchema = z.object({
  kind: z.literal("script"),
  ...base,
  script_id: z.string(),
  idea_id: z.string(),
  title: z.string(),
  platform: z.string(),
  duration_s: z.number().int(),
  version: z.number().int(),
  versions: z.array(z.object({ version: z.number().int(), created_at: z.string(), created_by: z.string(), model: z.string().nullable() })),
  sections: z.array(z.object({ type: z.string(), spoken: z.string(), on_screen: z.string().nullable(), start_pct: z.number(), end_pct: z.number() })),
  rules: z.array(z.object({ id: z.string(), severity: z.string(), ok: z.boolean(), label: z.string(), detail: z.string(), section: z.number().int().nullable(), source: z.string() })),
  judge: z.array(z.object({ variant: z.string(), lean: NumSchema })),
  frozen: z.object({ band: z.string(), at: z.string() }).nullable(),
});

export const TestSheetViewSchema = z.object({
  kind: z.literal("test"),
  ...base,
  test: z.object({ id: z.string().nullable(), hypothesis: z.string(), arms: z.array(z.object({ label: z.string(), posts: z.array(z.string()) })), state: z.string(), verdict: z.string() }),
});

export const AskViewSchema = z.object({
  kind: z.literal("ask"),
  ...base,
  q: z.string(),
  answer: z.string(),
  cited: z.array(z.object({ post_id: z.string(), caption: z.string(), ratio_text: z.string(), creator: z.string() })),
  suggestions: z.array(z.string()),
});

export const SetupViewSchema = z.object({
  kind: z.literal("setup"),
  ...base,
  checklist: z.array(ChecklistItemSchema),
  sources: z.array(z.object({ id: z.string(), platform: z.string(), handle: z.string(), kind: z.string(), paused: z.boolean(), label: z.string().nullable(), posts: z.number().int(), volatility_class: z.string().nullable() })),
  schedule: z.array(z.object({ job: z.string(), label: z.string(), cron: z.string(), money: z.boolean(), enabled: z.boolean(), line: z.string().nullable() })),
  keys: z.array(z.object({ id: z.string(), label: z.string(), state: z.string(), detail: z.string().nullable(), setup: z.string() })),
});

/** GET /internal/v1/audience (W10-29, W04's Home): one row per owned account; null is not read, never 0. */
export const AudienceViewSchema = z.object({
  as_of: z.string(),
  rows: z.array(
    z.object({
      source_id: z.string(),
      platform: z.string(),
      handle: z.string(),
      followers: z.number().int().nullable(),
      series: z.array(z.number().int().nullable()),
      delta_pct: z.number().nullable(),
    }),
  ),
});

export const PAGE_SCHEMAS = {
  today: TodayPageViewSchema,
  radar: RadarPageViewSchema,
  breakouts: BreakoutsPageViewSchema,
  playbook: PlaybookPageViewSchema,
  ideas: IdeasPageViewSchema,
  ledger: LedgerPageViewSchema,
} as const;
export const SHEET_SCHEMAS = { post: PostSheetViewSchema, event: EventSheetViewSchema, idea: IdeaSheetViewSchema, script: ScriptSheetViewSchema, test: TestSheetViewSchema } as const;
export type PageName = keyof typeof PAGE_SCHEMAS;
export type SheetKind = keyof typeof SHEET_SCHEMAS;
export const PAGES = Object.keys(PAGE_SCHEMAS) as PageName[];
export const SHEETS = Object.keys(SHEET_SCHEMAS) as SheetKind[];

export type NumT = z.infer<typeof NumSchema>;
export type Frame = z.infer<typeof FrameSchema>;
export type Mode = z.infer<typeof ModeSchema>;
export type PostCard = z.infer<typeof PostCardSchema>;
export type TodayPageView = z.infer<typeof TodayPageViewSchema>;
export type RadarPageView = z.infer<typeof RadarPageViewSchema>;
export type BreakoutsPageView = z.infer<typeof BreakoutsPageViewSchema>;
export type PlaybookPageView = z.infer<typeof PlaybookPageViewSchema>;
export type IdeasPageView = z.infer<typeof IdeasPageViewSchema>;
export type LedgerPageView = z.infer<typeof LedgerPageViewSchema>;
export type PostSheetView = z.infer<typeof PostSheetViewSchema>;
export type EventSheetView = z.infer<typeof EventSheetViewSchema>;
export type IdeaSheetView = z.infer<typeof IdeaSheetViewSchema>;
export type ScriptSheetView = z.infer<typeof ScriptSheetViewSchema>;
export type TestSheetView = z.infer<typeof TestSheetViewSchema>;
export type AskView = z.infer<typeof AskViewSchema>;
export type SetupView = z.infer<typeof SetupViewSchema>;
export type IdeaDetail = z.infer<typeof IdeaDetailSchema>;
export type SectionState = z.infer<typeof SectionStateSchema>;
export type CreatorNetworkView = z.infer<typeof CreatorNetworkViewSchema>;
export type BreakoutChartView = z.infer<typeof BreakoutChartViewSchema>;
export type HeroGraphsView = z.infer<typeof HeroGraphsSchema>;
export type AudienceView = z.infer<typeof AudienceViewSchema>;
