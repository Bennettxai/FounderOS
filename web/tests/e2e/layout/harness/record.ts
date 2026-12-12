/**
 * W16 layout records: the schema, the loader and the tolerance rules
 * (spec/v2/workstreams/W16-parity.md §3.1).
 *
 * A record is one JSON file per parity screen in `../records/<screen>.json`,
 * written by `scripts/fos/parity/gen-records.mjs` from a GladOS measure file
 * and the screen's annotations (`<screen>.src.json`). Records are never edited
 * by hand. This module has no Playwright or browser imports, so vitest, the
 * Playwright specs and the Node scripts under scripts/fos/parity all load it
 * (Node strips the types itself).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** The parity screens of W16 §3.6, in the table's order. */
export const PARITY_SCREENS = [
  'home',
  'usage',
  'brain',
  'skills',
  'blueprint',
  'studio-chat',
  'studio-library',
  'studio-queue',
  'studio-watch',
  'lab-top',
  'funnel',
] as const;
export type ParityScreen = (typeof PARITY_SCREENS)[number];

/**
 * Screens 2.1 keeps as 2.0 built them (W16 §3.6 "not parity screens": the
 * Calendar, W09-09). Their records live in `records/kept/`, are generated
 * from measures of the 2.0 build at its tag (scripts/fos/parity/capture-founderos-2.0.mjs),
 * and are checked by the screen's own spec with the selectors in
 * scripts/fos/parity/founderos-2.0-regions.json, because the kept code has
 * no data-layout tags.
 */
export const KEPT_SCREENS = ['studio-calendar'] as const;

/** The harness's checks, numbered as in W16 §3.2 (11 and 12 are the 390 checks of §3.4). */
export const CHECKS = {
  presence: 1,
  width: 2,
  height: 3,
  rows: 4,
  order: 5,
  containment: 6,
  overlap: 7,
  placement: 8,
  scroll: 9,
  sideways: 10,
  'order@390': 11,
  'column@390': 12,
} as const;
export type CheckName = keyof typeof CHECKS;
const CHECK_NAMES = Object.keys(CHECKS) as [CheckName, ...CheckName[]];

export const RECORDS_DIR = fileURLToPath(new URL('../records/', import.meta.url));
export const KEPT_RECORDS_DIR = fileURLToPath(new URL('../records/kept/', import.meta.url));

const id = z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]+$/, 'a region id is "<screen>.<region>", lower case');
const px = z.number().nonnegative();

export const ToleranceSchema = z
  .object({
    /** Fluid width: ± percentage points of the content box. */
    w_pts: z.number().positive(),
    /** Height, where the record gives one: ± percent. */
    h_pct: z.number().positive(),
    /** Row gaps: ± px. */
    gap_px: z.number().positive(),
    /** Row tops, one-column left edges, centring: within px. */
    align_px: z.number().positive(),
    /** Fixed sizes and bleed edges: ± px. */
    fixed_px: z.number().positive(),
    /**
     * A non-ready state keeps at least this percent of each region's ready
     * height (W16 §3.3: a collapsed card fails). Heights are data-dependent:
     * GladOS's own not-set-up Funnel keeps 65% of its ready row 3.
     */
    keep_h_pct: z.number().positive().max(100),
  })
  .strict();
export type Tolerance = z.infer<typeof ToleranceSchema>;
export type ToleranceKey = keyof Tolerance;

export const DEFAULT_TOLERANCE: Tolerance = { w_pts: 2.5, h_pct: 6, gap_px: 8, align_px: 12, fixed_px: 8, keep_h_pct: 50 };

export const RegionSchema = z
  .object({
    id,
    /** The region this one sits inside (check 6). */
    parent: id.optional(),
    /** GladOS width in px: fluid regions are checked as a share of the content box, fixed ones in px. */
    w: px.optional(),
    /** GladOS height in px: checked only where given (check 3). */
    h: px.optional(),
    /** A height floor in px ("at least 720 tall"), checked under check 3. */
    h_min: px.optional(),
    /** The baseline's box [x, y, w, h] (GladOS's; 2.0's for a kept screen), x and y relative to its content box: a drawing hint for the failure report, never asserted. */
    gladOS: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    /** Regions sharing a row run left to right in record order, tops aligned (check 4). */
    row: z.string().min(1).optional(),
    /** Px sizes GladOS's CSS fixes: both (true), or only the width or the height. */
    fixed: z.union([z.boolean(), z.enum(['w', 'h'])]).optional(),
    /** Spans the content box, or everything right of the sidebar (check 8). */
    bleed: z.enum(['content', 'right-of-sidebar']).optional(),
    /** Equal left and right margins in its parent (or the content box); viewport-center for modals (check 8). */
    align: z.enum(['center', 'viewport-center']).optional(),
    /** Its vertical centre sits above its parent's (check 8). */
    valign: z.enum(['above-center']).optional(),
    /** Its direct children form this many columns (check 4). */
    cols: z.number().int().positive().optional(),
    /** It pans instead of scrolling: content clipped, no active scroller (check 9). */
    pans: z.boolean().optional(),
    /** It, or an ancestor inside the page, is sticky or fixed (check 9). */
    sticky: z.boolean().optional(),
    /** Floating chrome: it may sit over its siblings (no overlap check; order compares tops). */
    floats: z.boolean().optional(),
    /** The states it is expected in. Default: every state. */
    states: z.array(z.string().min(1)).min(1).optional(),
    /** A value research 01 read off a PNG: doubled tolerance until a DOM measure replaces it. */
    estimated: z.boolean().optional(),
    note: z.string().optional(),
  })
  .strict();
export type Region = z.infer<typeof RegionSchema>;

export const StateSchema = z
  .object({
    /** `<module>Mock:<state>`: `layoutStates[<state>]` exported by web/tests/e2e/mocks/<module>.ts. */
    mock: z.string().regex(/^[a-z][a-zA-Z0-9]*Mock:[a-z0-9_]+$/, 'a state mock is "<module>Mock:<state>"'),
    /** A route other than the record's (a sub-page, a query). */
    path: z.string().startsWith('/').optional(),
    /** This state must keep that state's layout (W16 §3.3): same regions, boxes within tolerance. */
    keeps: z.string().min(1).optional(),
    /** The GladOS capture this state is paired with in research/v2/parity (§3.8). */
    capture: z.string().regex(/\.png$/).optional(),
  })
  .strict();
export type StateDef = z.infer<typeof StateSchema>;

export const OverrideSchema = z
  .object({
    region: id.optional(),
    check: z.enum(CHECK_NAMES),
    state: z.string().min(1).optional(),
    at: z.union([z.literal(1440), z.literal(390)]).optional(),
    /** Replaces the tolerance this check uses for this region. */
    tolerance: z.number().positive().optional(),
    /** Turns the check off for this region. */
    skip: z.boolean().optional(),
    reason: z.string().trim().min(10, 'an override needs a reason (at least 10 characters)'),
  })
  .strict()
  .refine((o) => o.tolerance !== undefined || o.skip === true, 'an override sets a tolerance or skip: true');
export type Override = z.infer<typeof OverrideSchema>;

export const At390Schema = z
  .object({
    /** The states checked at 390 × 844. */
    states: z.array(z.string().min(1)).min(1),
    /** The single-column order, top to bottom (regions absent from a state are left out of it). */
    order: z.array(id).min(1),
    /** The GladOS capture each 390 state pairs with. */
    captures: z.record(z.string(), z.string().regex(/\.png$/)).optional(),
  })
  .strict();

export const RecordSchema = z
  .object({
    $schema: z.string().optional(),
    screen: z.string().regex(/^[a-z0-9-]+$/),
    /** The workstream that builds this screen (P2 to P5). */
    owner: z.string().regex(/^W\d\d$/),
    route: z.string().startsWith('/'),
    phase: z.string().regex(/^P[0-9]$/),
    status: z.enum(['pending', 'enforced']),
    source: z.union([
      z
        .object({
          glados_sha: z.string().regex(/^[0-9a-f]{7,40}$/),
          measured: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          captures: z.array(z.string().regex(/\.png$/)).min(1),
          measures: z.string().min(1),
        })
        .strict(),
      /** A kept screen (W09-09, W16 §3.6): measured on the FounderOS 2.0 build at its tag. */
      z
        .object({
          founderos_tag: z.string().regex(/^fos-p[0-9]+$/),
          founderos_sha: z.string().regex(/^[0-9a-f]{7,40}$/),
          measured: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          captures: z.array(z.string().regex(/\.png$/)).min(1),
          measures: z.string().min(1),
        })
        .strict(),
    ]),
    viewport: z.object({ w: z.number().int().positive(), h: z.number().int().positive() }).strict(),
    content: z.object({ w: z.number().positive() }).strict(),
    states: z.record(z.string().regex(/^[a-z0-9_]+$/), z.union([StateSchema.shape.mock, StateSchema])),
    regions: z.array(RegionSchema).min(1),
    order: z.array(z.array(id).min(1)),
    children_order: z.record(id, z.array(id).min(2)),
    gaps: z.record(z.string(), px),
    /** Rows whose items line up by vertical centre instead of top. */
    row_align: z.record(z.string(), z.enum(['top', 'center'])).optional(),
    scroll: z.object({ page: z.boolean(), inner: z.array(id) }).strict(),
    tolerance: ToleranceSchema,
    overrides: z.array(OverrideSchema),
    at390: At390Schema.nullable(),
    note: z.string().optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const ids = new Set<string>();
    r.regions.forEach((g, i) => {
      if (ids.has(g.id)) issue(['regions', i, 'id'], `duplicate region ${g.id}`);
      ids.add(g.id);
      if (!g.id.startsWith(`${r.screen}.`)) issue(['regions', i, 'id'], `${g.id} must start with "${r.screen}."`);
      if ((g.fixed === true || g.fixed === 'w') && g.w === undefined) issue(['regions', i], `${g.id} has a fixed width but no w`);
      if ((g.fixed === true || g.fixed === 'h') && g.h === undefined) issue(['regions', i], `${g.id} has a fixed height but no h`);
      if (g.valign && !g.parent) issue(['regions', i], `${g.id} has valign but no parent to centre in`);
    });
    const states = Object.keys(r.states);
    if (!states.length) issue(['states'], 'a record needs at least one state');
    const known = (ref: string, path: (string | number)[]) => {
      if (!ids.has(ref)) issue(path, `unknown region ${ref}`);
    };
    const knownState = (s: string, path: (string | number)[]) => {
      if (!states.includes(s)) issue(path, `unknown state ${s}`);
    };
    r.regions.forEach((g, i) => {
      if (g.parent) {
        known(g.parent, ['regions', i, 'parent']);
        if (g.parent === g.id) issue(['regions', i, 'parent'], `${g.id} is its own parent`);
      }
      g.states?.forEach((s, j) => knownState(s, ['regions', i, 'states', j]));
    });
    r.order.forEach((grp, i) => grp.forEach((ref, j) => known(ref, ['order', i, j])));
    for (const [parent, kids] of Object.entries(r.children_order)) {
      known(parent, ['children_order', parent]);
      kids.forEach((k, j) => known(k, ['children_order', parent, j]));
    }
    r.scroll.inner.forEach((ref, i) => known(ref, ['scroll', 'inner', i]));
    const rows = new Set(r.regions.map((g) => g.row).filter(Boolean));
    for (const row of Object.keys(r.gaps)) if (!rows.has(row)) issue(['gaps', row], `gap for unknown row ${row}`);
    for (const row of Object.keys(r.row_align ?? {})) if (!rows.has(row)) issue(['row_align', row], `alignment for unknown row ${row}`);
    for (const [name, def] of Object.entries(r.states)) {
      const keeps = typeof def === 'string' ? undefined : def.keeps;
      if (keeps) {
        knownState(keeps, ['states', name, 'keeps']);
        if (keeps === name) issue(['states', name, 'keeps'], `${name} keeps itself`);
      }
    }
    r.overrides.forEach((o, i) => {
      if (o.region) known(o.region, ['overrides', i, 'region']);
      if (o.state) knownState(o.state, ['overrides', i, 'state']);
    });
    if (r.at390) {
      r.at390.states.forEach((s, i) => knownState(s, ['at390', 'states', i]));
      r.at390.order.forEach((ref, i) => known(ref, ['at390', 'order', i]));
    }
  });
export type LayoutRecord = z.infer<typeof RecordSchema>;

/** The record schema as JSON Schema, for records/records.schema.json (editors and reviewers; the loader uses zod). */
export function recordJsonSchema(): Record<string, unknown> {
  return {
    $id: 'records.schema.json',
    title: 'FounderOS layout parity record (W16)',
    ...(z.toJSONSchema(RecordSchema, { unrepresentable: 'any' }) as Record<string, unknown>),
  };
}

/** Parse and validate a record; throws with every problem listed. */
export function parseRecord(json: unknown, file = 'record'): LayoutRecord {
  const res = RecordSchema.safeParse(json);
  if (res.success) return res.data;
  const lines = res.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`);
  throw new Error(`${file} is not a valid layout record:\n${lines.join('\n')}`);
}

export function recordPath(screen: string, dir = RECORDS_DIR): string {
  return `${dir.replace(/\/$/, '')}/${screen}.json`;
}

export function loadRecord(screen: string, dir = RECORDS_DIR): LayoutRecord {
  const file = recordPath(screen, dir);
  return parseRecord(JSON.parse(readFileSync(file, 'utf8')), file);
}

/** Every record in the folder (not the `.src.json` annotations or the schema). */
export function loadRecords(dir = RECORDS_DIR): LayoutRecord[] {
  return readdirSync(dir)
    .filter((f) => /^[a-z0-9-]+\.json$/.test(f) && f !== 'records.schema.json')
    .sort()
    .map((f) => loadRecord(f.replace(/\.json$/, ''), dir));
}

/** A state with its shorthand expanded. */
export function stateDef(record: LayoutRecord, state: string): StateDef {
  const def = record.states[state];
  if (def === undefined) throw new Error(`${record.screen} has no state ${state} (it has ${Object.keys(record.states).join(', ')})`);
  return typeof def === 'string' ? { mock: def } : def;
}

export function stateNames(record: LayoutRecord): string[] {
  return Object.keys(record.states);
}

export const fixedW = (g: Region) => g.fixed === true || g.fixed === 'w';
export const fixedH = (g: Region) => g.fixed === true || g.fixed === 'h';

/** The regions expected in a state. */
export function regionsIn(record: LayoutRecord, state: string): Region[] {
  return record.regions.filter((g) => !g.states || g.states.includes(state));
}

export type ToleranceFor = { value: number; skip: false; source: 'record' | 'estimated' | 'override'; reason?: string } | { value: number; skip: true; source: 'override'; reason: string };

/**
 * The tolerance a check uses for one region: the record's, doubled when the
 * region is estimated, replaced (or skipped) by a matching override.
 */
export function toleranceFor(
  record: LayoutRecord,
  key: ToleranceKey,
  opts: { check: CheckName; region?: string; state?: string; at?: 1440 | 390 },
): ToleranceFor {
  const o = record.overrides.find(
    (x) =>
      x.check === opts.check &&
      (x.region === undefined || x.region === opts.region) &&
      (x.state === undefined || x.state === opts.state) &&
      (x.at === undefined || x.at === opts.at),
  );
  const base = record.tolerance[key];
  if (o?.skip) return { value: base, skip: true, source: 'override', reason: o.reason };
  if (o?.tolerance !== undefined) return { value: o.tolerance, skip: false, source: 'override', reason: o.reason };
  const region = opts.region ? record.regions.find((g) => g.id === opts.region) : undefined;
  if (region?.estimated) return { value: base * 2, skip: false, source: 'estimated' };
  return { value: base, skip: false, source: 'record' };
}

const PHASE = /^P([0-9])$/;
/** Phase number: 'P4' or 'p4' → 4. */
export function phaseNumber(phase: string): number {
  const m = PHASE.exec(phase.toUpperCase());
  if (!m) throw new Error(`not a phase: ${phase}`);
  return Number(m[1]);
}

/** File name for a state's capture or pair: the first state has no suffix (W16 §3.8). */
export function pairName(record: LayoutRecord, state: string, at: 1440 | 390 = 1440): string {
  const first = stateNames(record)[0];
  const suffix = state === first ? '' : `--${state.replace(/_/g, '-')}`;
  return `${record.screen}${at === 390 ? '@390' : ''}${suffix}`;
}
