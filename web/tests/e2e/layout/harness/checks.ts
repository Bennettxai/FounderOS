/**
 * The harness's checks (W16 §3.2 to §3.4) as pure functions over a record and
 * a measurement, so every failure is reported at once and the same rules run
 * on GladOS's own measures (records.test.ts) and on FounderOS pages.
 */
import { CHECKS, fixedH, fixedW, regionsIn, stateDef, toleranceFor, type CheckName, type LayoutRecord, type Region, type ToleranceKey } from './record.ts';
import type { Box, Measurement, RegionMeasure } from './measure.ts';

/** Sub-pixel slack for containment, overlap and order. */
const SLACK = 1;

export type CheckResult = {
  /** The check's number in W16 §3.2 (11 and 12: the 390 checks). */
  n: number;
  check: CheckName;
  region?: string;
  ok: boolean;
  expected: string;
  actual: string;
  /** One line naming the region, what was expected and what was found. */
  message: string;
  /** Set when an override turned the check off: its reason. */
  skipped?: string;
};

export type LayoutReport = {
  screen: string;
  state: string;
  at: 1440 | 390;
  status: LayoutRecord['status'];
  results: CheckResult[];
  failures: CheckResult[];
  ok: boolean;
  measurement: Measurement;
  /** Where each region should be, for the failure overlay (GladOS's box scaled to this content box, at the actual top when there is one). */
  expected: Record<string, Box>;
};

export type CheckOptions = {
  state: string;
  at?: 1440 | 390;
  /** The ready state's measurement, for a state that keeps another's layout (§3.3). */
  ready?: Measurement;
  /** Check only these regions (a GladOS capture that shows part of a record). */
  only?: string[];
};

const fmt = (n: number, d = 1) => (Number.isInteger(n) ? String(n) : n.toFixed(d));
/** A share of the content box, always two decimals. */
const pct = (n: number) => n.toFixed(2);
const right = (b: Box) => b.x + b.w;
const bottom = (b: Box) => b.y + b.h;

export function checkLayout(record: LayoutRecord, m: Measurement, opts: CheckOptions): LayoutReport {
  const at = opts.at ?? 1440;
  const state = opts.state;
  const def = stateDef(record, state);
  const results: CheckResult[] = [];
  const only = opts.only ? new Set(opts.only) : null;
  const inState = regionsIn(record, state).filter((g) => !only || only.has(g.id));
  const byId = new Map(record.regions.map((g) => [g.id, g]));

  const push = (check: CheckName, ok: boolean, expected: string, actual: string, message: string, region?: string, skipped?: string) =>
    results.push({ n: CHECKS[check], check, region, ok, expected, actual, message, ...(skipped ? { skipped } : {}) });
  const tol = (key: ToleranceKey, check: CheckName, region?: string) => toleranceFor(record, key, { check, region, state, at });
  /** Run one assertion through the override rules. */
  const assert = (check: CheckName, key: ToleranceKey, region: string | undefined, test: (t: number) => { ok: boolean; expected: string; actual: string; message: string }) => {
    const t = tol(key, check, region);
    const r = test(t.value);
    if (t.skip) push(check, true, r.expected, r.actual, `${r.message} (skipped: ${t.reason})`, region, t.reason);
    else push(check, r.ok, r.expected, r.actual, r.message, region);
  };

  const measured = (id: string): RegionMeasure | undefined => m.regions[id];
  const present = (id: string): Box | null => {
    const r = measured(id);
    return r && r.count >= 1 && r.visible && r.box ? r.box : null;
  };

  // 1. Presence.
  const presenceIds = at === 390 && record.at390 ? record.at390.order.filter((id) => inState.some((g) => g.id === id)) : inState.map((g) => g.id);
  for (const id of presenceIds) {
    const r = measured(id);
    const sel = `[data-layout="${id}"]`;
    if (!r || r.count === 0) push('presence', false, 'exactly one, visible', 'none', `${id}: missing (no ${sel} on the page)`, id);
    else if (r.count > 1) push('presence', false, 'exactly one, visible', `${r.count}`, `${id}: ${r.count} elements match ${sel}, expected exactly one`, id);
    else if (!r.visible || !r.box) push('presence', false, 'exactly one, visible', 'hidden', `${id}: present but not visible`, id);
    else push('presence', true, 'exactly one, visible', 'one', `${id}: present`, id);
  }

  // 10. No sideways scroll (both widths).
  {
    const { scrollW, innerW } = m.doc;
    const ok = scrollW <= innerW;
    push('sideways', ok, `scrollWidth <= ${innerW}`, `${scrollW}`, ok ? `no sideways scroll (${scrollW} px in a ${innerW} px window)` : `the page scrolls sideways: ${scrollW} px wide in a ${innerW} px window`);
  }

  if (at === 390) {
    if (!record.at390) throw new Error(`${record.screen} has no 390 record`);
    const ids = presenceIds.filter((id) => present(id));
    // 11. Order at 390.
    for (let i = 1; i < ids.length; i++) {
      const a = ids[i - 1]!;
      const b = ids[i]!;
      const ba = present(a)!;
      const bb = present(b)!;
      const floats = byId.get(a)?.floats || byId.get(b)?.floats;
      const ok = floats ? bb.y >= ba.y + SLACK : bb.y >= bottom(ba) - SLACK;
      push('order@390', ok, `${b} below ${a}`, `${b} top ${fmt(bb.y)}, ${a} ${floats ? 'top' : 'bottom'} ${fmt(floats ? ba.y : bottom(ba))}`,
        ok ? `${b} is below ${a}` : `${b}: not below ${a} at 390 (its top is ${fmt(bb.y)}, ${a}'s ${floats ? 'top' : 'bottom'} is ${fmt(floats ? ba.y : bottom(ba))}); expected order ${record.at390.order.join(', ')}`, b);
    }
    // 12. One column at 390.
    for (const id of ids) {
      const b = present(id)!;
      assert('column@390', 'align_px', id, (t) => {
        const d = b.x - m.content.x;
        return { ok: Math.abs(d) <= t, expected: `left edge at ${fmt(m.content.x)} ± ${t}`, actual: fmt(b.x), message: `${id}: left edge ${fmt(b.x)}, ${Math.abs(d) <= t ? 'in' : 'out of'} the single column (content box starts at ${fmt(m.content.x)}, ± ${t} px)` };
      });
    }
    return finish();
  }

  const shareOf = (w: number, of: number) => (w / of) * 100;

  // 2 and 3. Width and height against the record.
  for (const g of inState) {
    const b = present(g.id);
    if (!b) continue;
    if (g.w !== undefined) {
      if (fixedW(g)) {
        assert('width', 'fixed_px', g.id, (t) => ({
          ok: Math.abs(b.w - g.w!) <= t,
          expected: `${g.w} ± ${t} px`,
          actual: `${fmt(b.w)} px`,
          message: `${g.id}: width ${fmt(b.w)} px, expected ${g.w} ± ${t} px (fixed)`,
        }));
      } else {
        assert('width', 'w_pts', g.id, (t) => {
          const want = shareOf(g.w!, record.content.w);
          const got = shareOf(b.w, m.content.w);
          return {
            ok: Math.abs(got - want) <= t + 1e-9,
            expected: `${pct(want)}% ± ${t} points`,
            actual: `${pct(got)}%`,
            message: `${g.id}: width ${pct(got)}% of the content box (${fmt(b.w)} of ${fmt(m.content.w)} px), expected ${pct(want)}% ± ${t} points (GladOS ${g.w} of ${record.content.w})${g.estimated ? ', estimated' : ''}`,
          };
        });
      }
    }
    if (g.h !== undefined) {
      if (fixedH(g)) {
        assert('height', 'fixed_px', g.id, (t) => ({
          ok: Math.abs(b.h - g.h!) <= t,
          expected: `${g.h} ± ${t} px`,
          actual: `${fmt(b.h)} px`,
          message: `${g.id}: height ${fmt(b.h)} px, expected ${g.h} ± ${t} px (fixed)`,
        }));
      } else {
        assert('height', 'h_pct', g.id, (t) => {
          const pct = ((b.h - g.h!) / g.h!) * 100;
          return {
            ok: Math.abs(pct) <= t + 1e-9,
            expected: `${g.h} px ± ${t}%`,
            actual: `${fmt(b.h)} px (${pct >= 0 ? '+' : ''}${fmt(pct)}%)`,
            message: `${g.id}: height ${fmt(b.h)} px, expected ${g.h} px ± ${t}% (off by ${fmt(pct)}%)${g.estimated ? ', estimated' : ''}`,
          };
        });
      }
    }
    if (g.h_min !== undefined) {
      const ok = b.h >= g.h_min - SLACK;
      push('height', ok, `at least ${g.h_min} px`, `${fmt(b.h)} px`, `${g.id}: height ${fmt(b.h)} px, expected at least ${g.h_min} px`, g.id);
    }
  }

  // 2 and 3 again: a state that keeps another's layout matches that run (§3.3).
  if (def.keeps) {
    const ready = opts.ready;
    if (!ready) throw new Error(`${record.screen} › ${state} keeps ${def.keeps}: pass the ${def.keeps} run's measurement as opts.ready`);
    for (const g of inState) {
      const b = present(g.id);
      const r = ready.regions[g.id];
      const rb = r && r.count >= 1 && r.visible ? r.box : null;
      if (!b || !rb) continue;
      if (fixedW(g) && g.w !== undefined) {
        assert('width', 'fixed_px', g.id, (t) => ({
          ok: Math.abs(b.w - rb.w) <= t,
          expected: `${fmt(rb.w)} ± ${t} px (as in ${def.keeps})`,
          actual: `${fmt(b.w)} px`,
          message: `${g.id}: width ${fmt(b.w)} px in ${state}, expected ${fmt(rb.w)} ± ${t} px as in ${def.keeps}`,
        }));
      } else {
        assert('width', 'w_pts', g.id, (t) => {
          const want = shareOf(rb.w, ready.content.w);
          const got = shareOf(b.w, m.content.w);
          return {
            ok: Math.abs(got - want) <= t + 1e-9,
            expected: `${pct(want)}% ± ${t} points (as in ${def.keeps})`,
            actual: `${pct(got)}%`,
            message: `${g.id}: width ${pct(got)}% of the content box in ${state}, expected ${pct(want)}% ± ${t} points as in ${def.keeps}`,
          };
        });
      }
      assert('height', 'keep_h_pct', g.id, (t) => {
        const kept = (b.h / rb.h) * 100;
        return {
          ok: kept >= t - 1e-9,
          expected: `at least ${t}% of ${fmt(rb.h)} px (${def.keeps})`,
          actual: `${fmt(b.h)} px (${fmt(kept)}%)`,
          message: `${g.id}: height ${fmt(b.h)} px in ${state} is ${fmt(kept)}% of its ${def.keeps} height ${fmt(rb.h)} px, expected at least ${t}% (a collapsed card)`,
        };
      });
    }
  }

  // 4. Rows: tops aligned, left to right, gaps; and column counts.
  const rows = new Map<string, Region[]>();
  for (const g of inState) if (g.row && present(g.id)) rows.set(g.row, [...(rows.get(g.row) ?? []), g]);
  for (const [row, regs] of rows) {
    if (regs.length < 2) continue;
    const mode = record.row_align?.[row] ?? 'top';
    const key = (b: Box) => (mode === 'center' ? b.y + b.h / 2 : b.y);
    const vals = regs.map((g) => key(present(g.id)!));
    const spread = Math.max(...vals) - Math.min(...vals);
    const worst = regs[vals.indexOf(Math.max(...vals))]!.id;
    assert('rows', 'align_px', worst, (t) => ({
      ok: spread <= t,
      expected: `${mode === 'center' ? 'centres' : 'tops'} within ${t} px`,
      actual: `spread ${fmt(spread)} px`,
      message: `row ${row}: ${mode === 'center' ? 'centres' : 'tops'} ${regs.map((g, i) => `${g.id} ${fmt(vals[i]!)}`).join(', ')} (spread ${fmt(spread)} px), expected within ${t} px`,
    }));
    for (let i = 1; i < regs.length; i++) {
      const a = regs[i - 1]!;
      const c = regs[i]!;
      const ba = present(a.id)!;
      const bc = present(c.id)!;
      const ok = bc.x >= right(ba) - SLACK;
      push('rows', ok, `${c.id} right of ${a.id}`, `${c.id} left ${fmt(bc.x)}, ${a.id} right ${fmt(right(ba))}`,
        ok ? `row ${row}: ${c.id} is right of ${a.id}` : `${c.id}: not right of ${a.id} (left ${fmt(bc.x)} < ${fmt(right(ba))}); row ${row} runs ${regs.map((g) => g.id).join(', ')}`, c.id);
      const want = record.gaps[row];
      if (want !== undefined) {
        const gap = bc.x - right(ba);
        assert('rows', 'gap_px', c.id, (t) => ({
          ok: Math.abs(gap - want) <= t,
          expected: `${want} ± ${t} px`,
          actual: `${fmt(gap)} px`,
          message: `row ${row}: gap ${a.id} to ${c.id} is ${fmt(gap)} px, expected ${want} ± ${t} px`,
        }));
      }
    }
  }
  for (const g of inState) {
    if (g.cols === undefined || !present(g.id)) continue;
    const got = measured(g.id)!.cols;
    push('rows', got === g.cols, `${g.cols} columns`, `${got ?? 'no children'}`, `${g.id}: ${got ?? 'no'} columns, expected ${g.cols}`, g.id);
  }

  // 5. Order: groups top to bottom; children top to bottom in their parent.
  const below = (a: string, b: string): { ok: boolean; detail: string } => {
    const ba = present(a)!;
    const bb = present(b)!;
    if (byId.get(a)?.floats || byId.get(b)?.floats) return { ok: bb.y >= ba.y + SLACK, detail: `top ${fmt(bb.y)}, ${a}'s top ${fmt(ba.y)}` };
    return { ok: bb.y >= bottom(ba) - SLACK, detail: `top ${fmt(bb.y)}, ${a}'s bottom ${fmt(bottom(ba))}` };
  };
  const groups = record.order.map((grp) => grp.filter((id) => inState.some((g) => g.id === id) && present(id))).filter((grp) => grp.length);
  for (let i = 1; i < groups.length; i++) {
    for (const a of groups[i - 1]!) {
      for (const b of groups[i]!) {
        const r = below(a, b);
        push('order', r.ok, `${b} below ${a}`, r.detail, r.ok ? `${b} is below ${a}` : `${b}: not below ${a} (${r.detail}); expected order ${record.order.map((x) => x.join(' | ')).join(', then ')}`, b);
      }
    }
  }
  for (const [parent, kids] of Object.entries(record.children_order)) {
    const ids = kids.filter((id) => inState.some((g) => g.id === id) && present(id));
    for (let i = 1; i < ids.length; i++) {
      const r = below(ids[i - 1]!, ids[i]!);
      push('order', r.ok, `${ids[i]} below ${ids[i - 1]}`, r.detail,
        r.ok ? `${ids[i]} is below ${ids[i - 1]}` : `${ids[i]}: not below ${ids[i - 1]} in ${parent} (${r.detail}); expected ${kids.join(', ')}`, ids[i]);
    }
  }

  // 6. Containment.
  for (const g of inState) {
    if (!g.parent) continue;
    const b = present(g.id);
    const p = present(g.parent);
    if (!b || !p) continue;
    const out = { left: p.x - b.x, top: p.y - b.y, right: right(b) - right(p), bottom: bottom(b) - bottom(p) };
    const worst = Object.entries(out).sort((x, y) => y[1] - x[1])[0]!;
    const ok = worst[1] <= SLACK;
    push('containment', ok, `inside ${g.parent}`, ok ? 'inside' : `${fmt(worst[1])} px out on the ${worst[0]}`,
      ok ? `${g.id} is inside ${g.parent}` : `${g.id}: sticks out of ${g.parent} by ${fmt(worst[1])} px on the ${worst[0]}`, g.id);
  }

  // 7. Overlap between siblings.
  const siblings = new Map<string, Region[]>();
  for (const g of inState) if (!g.floats && present(g.id)) siblings.set(g.parent ?? '', [...(siblings.get(g.parent ?? '') ?? []), g]);
  for (const regs of siblings.values()) {
    for (let i = 0; i < regs.length; i++) {
      for (let j = i + 1; j < regs.length; j++) {
        const a = present(regs[i]!.id)!;
        const c = present(regs[j]!.id)!;
        const ow = Math.min(right(a), right(c)) - Math.max(a.x, c.x);
        const oh = Math.min(bottom(a), bottom(c)) - Math.max(a.y, c.y);
        const ok = !(ow > SLACK && oh > SLACK);
        push('overlap', ok, 'no overlap', ok ? 'none' : `${fmt(ow)} × ${fmt(oh)} px`,
          ok ? `${regs[i]!.id} and ${regs[j]!.id} do not overlap` : `${regs[j]!.id}: overlaps ${regs[i]!.id} by ${fmt(ow)} × ${fmt(oh)} px`, regs[j]!.id);
      }
    }
  }

  // 8. Bleed and centring.
  for (const g of inState) {
    const b = present(g.id);
    if (!b) continue;
    if (g.bleed) {
      const span = g.bleed === 'content' ? m.content : (m.main ?? m.content);
      const what = g.bleed === 'content' ? 'the content box' : 'everything right of the sidebar';
      assert('placement', 'fixed_px', g.id, (t) => {
        const dl = b.x - span.x;
        const dr = right(span) - right(b);
        const db = g.bleed === 'right-of-sidebar' ? m.viewport.h - bottom(b) : 0;
        const ok = Math.abs(dl) <= t && Math.abs(dr) <= t && db <= t;
        const gaps = [Math.abs(dl) > t ? `${fmt(dl)} px short on the left` : '', Math.abs(dr) > t ? `${fmt(dr)} px short on the right` : '', db > t ? `${fmt(db)} px short of the window's bottom` : ''].filter(Boolean);
        return {
          ok,
          expected: `spans ${what} (${fmt(span.x)} to ${fmt(right(span))}) ± ${t} px`,
          actual: `${fmt(b.x)} to ${fmt(right(b))}`,
          message: ok ? `${g.id}: spans ${what}` : `${g.id}: does not bleed across ${what}: ${gaps.join(', ')} (box ${fmt(b.x)} to ${fmt(right(b))}, expected ${fmt(span.x)} to ${fmt(right(span))})`,
        };
      });
    }
    if (g.align) {
      const p = g.align === 'viewport-center' ? { x: 0, y: 0, w: m.doc.clientW, h: m.viewport.h } : g.parent ? present(g.parent) : m.content;
      if (p) {
        const within = g.align === 'viewport-center' ? 'the window' : g.parent ?? 'the content box';
        assert('placement', 'align_px', g.id, (t) => {
          const l = b.x - p.x;
          const r = right(p) - right(b);
          return {
            ok: Math.abs(l - r) <= t,
            expected: `equal margins in ${within} ± ${t} px`,
            actual: `left ${fmt(l)}, right ${fmt(r)}`,
            message: `${g.id}: ${Math.abs(l - r) <= t ? 'centred' : 'off-centre'} in ${within}: left margin ${fmt(l)} px, right ${fmt(r)} px (± ${t})`,
          };
        });
      }
    }
    if (g.valign === 'above-center' && g.parent) {
      const p = present(g.parent);
      if (p) {
        const c = b.y + b.h / 2;
        const pc = p.y + p.h / 2;
        push('placement', c < pc, `centre above ${fmt(pc)}`, `centre ${fmt(c)}`, `${g.id}: vertical centre ${fmt(c)}, expected above ${g.parent}'s centre ${fmt(pc)}`, g.id);
      }
    }
  }

  // 9. Scroll: the page, inner scrollers, panning regions, sticky regions.
  if (record.scroll.page) {
    const ok = !m.page.tall || m.page.scrollsBy !== null;
    push('scroll', ok, 'the page scrolls when taller than the window', m.page.scrollsBy ?? (m.page.tall ? 'does not scroll' : 'fits'),
      ok ? `page scroll: ${m.page.tall ? `scrolled by the ${m.page.scrollsBy}` : 'fits the window'}` : 'the page is taller than the window but does not scroll (an inner box scrolls instead, or overflow is hidden)');
  } else {
    const ok = m.page.scrollsBy === null;
    push('scroll', ok, 'the page fits the window', m.page.scrollsBy ?? 'fits', ok ? 'the page fits the window' : `the page scrolls (by the ${m.page.scrollsBy}); the record says it fits the window`);
  }
  const inner = new Set(record.scroll.inner);
  const pans = new Set(inState.filter((g) => g.pans).map((g) => g.id));
  const inStateIds = new Set(inState.map((g) => g.id));
  for (const s of m.scrollers) {
    const chain = s.regions.filter((id) => inStateIds.has(id));
    if (!chain.length) continue;
    const pansIn = chain.find((id) => pans.has(id));
    if (pansIn) {
      push('scroll', false, 'pans, no scroller', `${s.el} scrolls`, `${pansIn}: pans but contains an active scroller (${s.el}, ${s.scrollH} of ${s.clientH} px)`, pansIn);
      continue;
    }
    const allowed = chain.some((id) => inner.has(id));
    push('scroll', allowed, inner.size ? `only ${[...inner].join(', ')} scroll inside` : 'no inner scrollers', `${s.el} scrolls`,
      allowed ? `${chain[0]}: inner scroller allowed (${s.el})` : `${chain[0]}: has an inner scroller (${s.el}, ${s.scrollH} of ${s.clientH} px); ${inner.size ? `only ${[...inner].join(', ')} may scroll inside the page` : 'nothing scrolls inside this page'}`, chain[0]);
  }
  for (const id of pans) {
    const r = measured(id);
    if (!r || !present(id)) continue;
    push('scroll', r.clipped, 'overflow hidden (pans)', r.clipped ? 'clipped' : 'overflow visible',
      r.clipped ? `${id}: clipped, pans` : `${id}: pans, so its content must be clipped (overflow hidden), but it is not`, id);
  }
  for (const g of inState) {
    if (!g.sticky || !present(g.id)) continue;
    const r = measured(g.id)!;
    push('scroll', r.sticky, 'sticky or fixed', r.sticky ? 'sticky' : 'static', r.sticky ? `${g.id}: sticky` : `${g.id}: expected sticky (it or a parent position: sticky or fixed), found it scrolls away`, g.id);
  }

  return finish();

  function finish(): LayoutReport {
    const failures = results.filter((r) => !r.ok);
    return { screen: record.screen, state, at, status: record.status, results, failures, ok: failures.length === 0, measurement: m, expected: expectedBoxes(record, m, inState, at) };
  }
}

/** Expected boxes for the overlay: GladOS's x scaled to this content box, the actual top when there is one. */
export function expectedBoxes(record: LayoutRecord, m: Measurement, regions: Region[], at: 1440 | 390): Record<string, Box> {
  const out: Record<string, Box> = {};
  if (at === 390) return out;
  const scale = m.content.w / record.content.w;
  for (const g of regions) {
    const r = m.regions[g.id];
    const actual = r && r.count >= 1 && r.visible ? r.box : null;
    const hint = g.gladOS;
    const w = g.w !== undefined ? (fixedW(g) ? g.w : g.w * scale) : (actual?.w ?? (hint ? hint[2] * scale : undefined));
    const h = g.h ?? actual?.h ?? hint?.[3];
    if (w === undefined || h === undefined) continue;
    const x = hint ? m.content.x + hint[0] * (fixedW(g) ? 1 : scale) : actual?.x;
    const y = actual?.y ?? (hint ? m.content.y + hint[1] : undefined);
    if (x === undefined || y === undefined) continue;
    out[g.id] = { x, y, w, h };
  }
  return out;
}

/** Failures as one message, every one listed (the harness never stops at the first). */
export function describeFailures(report: LayoutReport): string {
  const head = `${report.screen} › ${report.state}${report.at === 390 ? ' @390' : ''}: ${report.failures.length} of ${report.results.length} layout checks failed`;
  return [head, ...report.failures.map((f) => `  [${f.n} ${f.check}] ${f.message}`)].join('\n');
}
