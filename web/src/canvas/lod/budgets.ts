import { z } from 'zod';

/**
 * C-08 (spec/v3/workstreams/C-canvas.md §3.7, §3.8): the shape of
 * `budgets.json`, the live-window budgets per K2 `live_cost`, written by the
 * P0 benchmark sweep (web/tests/e2e/canvas/perf/budget-sweep.canvas.spec.ts)
 * from measurements, with the machine, Chrome version, date and the load
 * samples it was measured under (CR27). `budgets.schema.json` is this schema
 * as JSON Schema; budgets.test.ts keeps the two equal and validates the file.
 * The LOD controller (C-30) and the override (C-32) read `budgets`.
 */

const count = z.int().min(0).max(64);

export const LiveBudgets = z
  .object({
    /** Iframes live and taking input (hot). */
    iframe: count,
    /** Iframes mounted at all, hot and warm; past it an iframe is frozen. */
    iframe_mounted: count,
    /** WebGL contexts (terminals with the GPU renderer); at most the context cap minus 4. */
    webgl: count,
    /** Videos playing. */
    video: count,
    /** Live desktop and browser streams. */
    stream: count,
    /** Native views (browser_local): one at a time, by C §3.10, not measured. */
    native: z.literal(1),
  })
  .strict();

const PointRecord = z.object({ value: z.int().min(0), pass: z.boolean(), valid: z.boolean() }).strict();
const Sweep = z
  .object({
    values: z.array(PointRecord),
    step: z.int().min(1),
    largest_passing: z.int().min(0).nullable(),
  })
  .strict();
const ScenarioCheck = z
  .object({
    live: z.record(z.string(), z.int().min(0)),
    pass: z.boolean(),
    valid: z.boolean(),
    fps: z.array(z.number()),
    p95_ms: z.array(z.number()),
    long_tasks: z.array(z.int().min(0)),
  })
  .strict();

export const BudgetsFile = z
  .object({
    version: z.literal(1),
    budgets: LiveBudgets,
    measured: z
      .object({
        date: z.iso.date(),
        machine: z.string().min(1),
        chrome: z.string().min(1),
        gpu: z.string().min(1),
        viewport: z.object({ width: z.int(), height: z.int(), dpr: z.number() }).strict(),
        criteria: z.string().min(1),
        webgl_context_cap: z.int().min(1),
        /** CR27: every run's 1-minute load samples, every 10 s, and whether all stayed under 8. */
        load: z.object({ limit: z.literal(8), min: z.number(), max: z.number(), samples: z.array(z.number()).min(1) }).strict(),
        /** True when some run stayed above the load limit after its retries: the numbers are a report, not a gate. */
        report_only: z.boolean(),
        runs: z.int().min(1),
        sweep: z.object({ iframe: Sweep, iframe_warm: Sweep, webgl: Sweep, video: Sweep, stream: Sweep }).strict(),
        scenario_a: z.object({ starting: ScenarioCheck, at_budgets: ScenarioCheck }).strict(),
        notes: z.array(z.string()),
      })
      .strict(),
  })
  .strict();

export type LiveBudgets = z.infer<typeof LiveBudgets>;
export type BudgetsFile = z.infer<typeof BudgetsFile>;

/** `budgets.schema.json`, generated from the zod schema. */
export const budgetsJsonSchema = () => z.toJSONSchema(BudgetsFile);
