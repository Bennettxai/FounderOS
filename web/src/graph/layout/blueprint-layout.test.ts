import { describe, expect, it } from 'vitest';
import { buildBlueprint, blueprint130, blueprint300 } from '../../../tests/e2e/blueprint-data';
import { BP, SPINE, contains, isOpenAt, layoutBlueprintHierarchy, overlaps, type BlueprintLayout, type BpGroup } from './blueprint';
import { buildModel, focusSet, pathOf, routerOf, searchHits, statusLabel, suggestions, visibleEdges, visibleGroups, visibleNodes } from '@/modules/blueprint/model';
import type { BlueprintGraph } from '@/modules/blueprint/api';
import type { Rect } from '../types';

const asGraph = (f: ReturnType<typeof buildBlueprint>) => f as unknown as BlueprintGraph;
type F = ReturnType<typeof buildBlueprint>;

function layout(f: F, level = 3, toggled = new Set<string>()) {
  const m = buildModel(asGraph(f));
  return layoutBlueprintHierarchy({
    containers: f.meta.containers,
    groups: f.meta.groups as BpGroup[],
    nodes: f.nodes as never,
    isOpen: (g) => isOpenAt(level, g, toggled),
    operatorId: f.meta.operator_id,
    routerId: routerOf(m),
  });
}

/** Every box the layout draws: containers, groups, cards and glyphs. */
function boxes(l: BlueprintLayout): [string, Rect][] {
  return [
    ...[...l.containers.values()].map((c) => [c.id, c.rect] as [string, Rect]),
    ...[...l.groups.values()].map((g) => [g.id, g.rect] as [string, Rect]),
    ...[...l.nodes.entries()],
    ...[...l.glyphs.entries()],
  ];
}

describe('layoutBlueprintHierarchy, top-down (W08-05)', () => {
  it('is deterministic for the same input', () => {
    for (const f of [blueprint300(), blueprint130()]) {
      const a = layout(f);
      const b = layout(f);
      expect(JSON.stringify([...a.nodes, ...a.glyphs, ...a.groups, ...a.containers])).toBe(JSON.stringify([...b.nodes, ...b.glyphs, ...b.groups, ...b.containers]));
    }
  });

  it('draws every node exactly once, as a card, a glyph or a head, with no two boxes overlapping', () => {
    for (const level of [1, 2, 3]) {
      const f = blueprint300();
      const l = layout(f, level);
      const cards = [...l.nodes.entries(), ...l.glyphs.entries()];
      const ids = new Set(cards.map(([id]) => id));
      for (const id of l.heads.keys()) expect(ids.has(id), `${id} is a head and a card`).toBe(false);
      for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) expect(overlaps(cards[i][1], cards[j][1]), `${cards[i][0]} / ${cards[j][0]}`).toBe(false);
      if (level === 3) expect(l.nodes.size + l.glyphs.size + l.heads.size).toBe(f.nodes.length);
      // Every drawn node is anchored (its own box or its collapsed group's).
      for (const n of f.nodes) expect(l.anchor.has(n.id), n.id).toBe(true);
      // Sibling groups never overlap; every card sits inside its group, every group inside its container.
      const gs = [...l.groups.values()];
      for (let i = 0; i < gs.length; i++)
        for (let j = i + 1; j < gs.length; j++) {
          const a = gs[i];
          const b = gs[j];
          if (contains(a.rect, b.rect) || contains(b.rect, a.rect)) continue;
          expect(overlaps(a.rect, b.rect), `${a.id} / ${b.id}`).toBe(false);
        }
      for (const g of gs) expect(contains(l.containers.get(g.container)!.rect, g.rect), `${g.id} in ${g.container}`).toBe(true);
      for (const [id, r] of l.nodes) {
        const gid = String(f.nodes.find((n) => n.id === id)!.data.group_id);
        expect(contains(l.groups.get(gid)!.rect, r), `${id} in ${gid}`).toBe(true);
      }
      // Containers never overlap each other.
      const cs = [...l.containers.values()];
      for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) expect(overlaps(cs[i].rect, cs[j].rect)).toBe(false);
    }
  });

  it('stacks the containers top to bottom in order, with the operator above the workspace', () => {
    const f = blueprint130();
    const l = layout(f, 2);
    const order = f.meta.containers.map((c) => c.id);
    expect(order[0]).toBe('container:workspace');
    expect(order[1]).toBe('container:install');
    expect(order.at(-1)).toBe('container:cloud');
    const tops = order.map((id) => l.containers.get(id)!.rect);
    for (let i = 1; i < tops.length; i++) expect(tops[i].y, order[i]).toBeGreaterThanOrEqual(tops[i - 1].y + tops[i - 1].h + BP.CONT_GAP);
    const op = l.glyphs.get(f.meta.operator_id!)!;
    expect(op.shape).toBe('operator');
    expect(op.y + op.h).toBeLessThan(tops[0].y);
    // Inside the workspace: the hero, then the diamond, then the departments' bus row, then Skills, People, Unassigned.
    const hero = l.glyphs.get(f.nodes.find((n) => n.kind === 'core')!.id)!;
    const diamond = [...l.glyphs.values()].find((g) => g.shape === 'diamond')!;
    expect(hero.shape).toBe('hero');
    expect(diamond.y).toBeGreaterThan(hero.y + hero.h);
    const depts = f.meta.groups.filter((g) => g.id.startsWith('group:department:')).map((g) => l.groups.get(g.id)!.rect);
    for (const d of depts) expect(d.y).toBeGreaterThan(diamond.y + diamond.h);
    // Overview: the six departments' cards on one bus row (open frames wrap at 2,600).
    const overview = layout(f, 1);
    const shut = f.meta.groups.filter((g) => g.id.startsWith('group:department:')).map((g) => overview.groups.get(g.id)!.rect);
    expect(new Set(shut.map((d) => d.y)).size).toBe(1);
    for (let i = 1; i < shut.length; i++) expect(shut[i].x).toBeGreaterThan(shut[i - 1].x);
    const second = ['group:skills', 'group:people', 'group:unassigned'].map((id) => l.groups.get(id)?.rect).filter((r): r is Rect => !!r);
    expect(second.length).toBeGreaterThanOrEqual(2);
    const lowest = Math.max(...depts.map((d) => d.y + d.h));
    for (const r of second) expect(r.y).toBeGreaterThan(lowest);
    for (let i = 1; i < second.length; i++) expect(second[i].x).toBeGreaterThan(second[i - 1].x);
    expect(l.bus?.ids.length).toBe(depts.length);
  });

  it('leaves the operator out of People and Conductor out of Unassigned, so each appears once', () => {
    const f = blueprint130();
    const l = layout(f, 3);
    const op = f.meta.operator_id!;
    const m = buildModel(asGraph(f));
    const router = routerOf(m)!;
    expect(l.glyphs.get(op)?.shape).toBe('operator');
    expect(l.glyphs.get(router)?.shape).toBe('diamond');
    expect(l.nodes.has(op)).toBe(false);
    expect(l.nodes.has(router)).toBe(false);
    expect(l.groups.get('group:people')!.count).toBe(f.meta.groups.find((g) => g.id === 'group:people')!.members.length - 1);
  });

  it('adding a thing to one group grows only that group: every other group keeps its size and x, rows below move down together', () => {
    const f = buildBlueprint({ departments: 4, agentsPerDept: 4 });
    const before = layout(f);
    const g = buildBlueprint({ departments: 4, agentsPerDept: 4 });
    const dept = g.meta.groups.find((x) => x.id.startsWith('group:department:'))!;
    g.nodes.push({
      id: 'agent:new',
      kind: 'agent',
      label: 'New',
      status: 'live',
      data: { group_id: dept.id },
    });
    dept.members.push('agent:new');
    const after = layout(g);
    const grew = after.groups.get(dept.id)!;
    const was = before.groups.get(dept.id)!;
    expect(grew.rect.h).toBeGreaterThan(was.rect.h);
    expect(grew.rect.w).toBe(was.rect.w);
    const dy = new Set<number>();
    for (const [id, a] of before.groups) {
      if (id === dept.id) continue;
      const b = after.groups.get(id)!;
      expect([b.rect.x, b.rect.w, b.rect.h], id).toEqual([a.rect.x, a.rect.w, a.rect.h]);
      if (a.rect.y <= was.rect.y) expect(b.rect.y, `${id} is in or above the grown row`).toBe(a.rect.y);
      else dy.add(b.rect.y - a.rect.y);
    }
    expect(dy.size, 'every group below moves by the same amount').toBeLessThanOrEqual(1);
  });

  it('puts every box on the 24-unit grid and never lets a row pass 2,600 units', () => {
    for (const level of [1, 2, 3])
      for (const f of [blueprint300(), blueprint130(), buildBlueprint()]) {
        const l = layout(f, level);
        for (const [id, r] of boxes(l)) {
          // The diamond centres on the spine instead (92 units wide: see SPINE).
          if ((r as { shape?: string }).shape === 'diamond') expect(r.x + r.w / 2).toBe(SPINE);
          else expect(Math.abs(r.x % BP.GRID), `${id} x ${r.x}`).toBe(0);
          expect(Math.abs(r.y % BP.GRID), `${id} y ${r.y}`).toBe(0);
        }
        for (const w of l.rowWidths) expect(w).toBeLessThanOrEqual(BP.MAX_ROW);
        for (const g of l.groups.values()) expect(g.rect.w).toBeLessThanOrEqual(BP.MAX_ROW);
      }
  });

  it('uses the §4.1 sizes', () => {
    const f = blueprint130();
    const l = layout(f, 3);
    const shapes = new Map<string, Rect>();
    for (const r of [...l.nodes.values(), ...l.glyphs.values()]) shapes.set(r.shape, r);
    expect([shapes.get('card')!.w, shapes.get('card')!.h]).toEqual([264, 80]);
    expect([shapes.get('compact')!.w, shapes.get('compact')!.h]).toEqual([216, 60]);
    expect([shapes.get('hero')!.w, shapes.get('hero')!.h]).toEqual([400, 108]);
    expect([shapes.get('operator')!.w, shapes.get('operator')!.h]).toEqual([112, 112]);
    expect([shapes.get('diamond')!.w, shapes.get('diamond')!.h]).toEqual([92, 92]);
    const closed = layout(f, 1);
    for (const g of closed.groups.values()) expect([g.rect.w, g.rect.h]).toEqual([312, 84]);
    for (const g of l.groups.values()) {
      expect(g.rect.w).toBeGreaterThanOrEqual(312);
      expect(g.rect.h).toBeGreaterThanOrEqual(84);
    }
  });

  it('a fresh install draws the workspace and This install; the operator is absent without an owner node', () => {
    const f = buildBlueprint({ fresh: true });
    const l = layout(f, 2);
    expect([...l.containers.keys()]).toEqual(['container:workspace', 'container:install']);
    expect([...l.glyphs.values()].map((g) => g.shape)).toEqual(['hero']);
  });

  it('level 1 shuts every group, level 2 opens up to level 2, level 3 opens all; a toggle flips one', () => {
    const g = { id: 'g', level: 2 };
    expect(isOpenAt(1, g, new Set())).toBe(false);
    expect(isOpenAt(2, g, new Set())).toBe(true);
    expect(isOpenAt(2, { id: 'p', level: 3 }, new Set())).toBe(false);
    expect(isOpenAt(3, { id: 'p', level: 3 }, new Set())).toBe(true);
    expect(isOpenAt(2, g, new Set(['g']))).toBe(false);
  });
});

describe('Blueprint model (M09-U02 to U04)', () => {
  const f = buildBlueprint({ problem: true });
  const m = buildModel(asGraph(f));

  it('hiding a kind removes its nodes and edges; groups of only hidden kinds go too', () => {
    const hidden = new Set(['skill']);
    const nodes = visibleNodes(m, hidden);
    expect(nodes.some((n) => n.kind === 'skill')).toBe(false);
    const drawn = new Set(nodes.map((n) => n.id));
    expect(visibleEdges(m, drawn).some((e) => e.kind === 'uses_skill')).toBe(false);
    expect(visibleGroups(m, hidden).some((g) => g.id === 'group:skills')).toBe(false);
  });

  it('focus keeps the item and its direct relations', () => {
    const rep = f.nodes.find((n) => n.label === 'Rep')!.id;
    const s = focusSet(m, rep)!;
    expect(s.nodes.has(rep)).toBe(true);
    for (const e of f.edges.filter((x) => x.source === rep)) expect(s.nodes.has(e.target)).toBe(true);
    expect(s.nodes.has(f.nodes.find((n) => n.label === 'Planner')!.id)).toBe(false);
  });

  it('paths, search, labels and suggestions', () => {
    const rep = f.nodes.find((n) => n.label === 'Rep')!.id;
    expect(pathOf(m, rep).map((p) => p.label)).toEqual(['Acme', 'Departments', 'Sales', 'Rep']);
    expect(searchHits(m, 'plan')[0].label).toBe('Planner');
    expect(searchHits(m, 'a').length).toBeLessThanOrEqual(16);
    expect(statusLabel('connector', 'configured')).toBe('Key saved');
    expect(statusLabel('skill', 'configured')).toBe('Draft');
    expect(suggestions('agent', 'Rep')[0]).toBe('What does Rep do, and is it wired?');
  });

  it('the router is the agent with a pillar edge from the core', () => {
    expect(m.nodes.get(routerOf(m)!)!.label).toBe('Conductor');
  });
});
